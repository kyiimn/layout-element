import { describe, expect, it } from 'vitest';
import {
  detectBookSyncDrift,
  resolveBookStyleSourceId,
  synchronizeBook,
  synchronizeBookDocument,
} from './book-sync';
import type {
  BookData,
  BookSyncOptions,
  CrossReferenceFormatData,
  DocumentData,
  MasterPageData,
  PageData,
  TocStyleDefinition,
} from '../types';

const makePage = (id: string, extra: Partial<PageData> = {}): PageData => ({
  id,
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: {},
  ...extra,
});

const makeMaster = (
  id: string,
  prefix: string,
  name: string,
  extra: Partial<MasterPageData> = {},
): MasterPageData => ({
  id,
  prefix,
  name,
  pages: [makePage(`${id}-slot`, { width: 210, height: 297, columns: 1, gap: 0, paragraphStyle: {}, textStyle: {} })],
  ...extra,
});

const tocStyle = (id: string, name: string): TocStyleDefinition => ({
  id,
  name,
  title: '목차',
  entries: [{ sourceStyleName: '제목', level: 1 }],
});

const xrefFormat = (id: string, name: string): CrossReferenceFormatData => ({
  id,
  name,
  buildingBlocks: [{ type: 'pageNum' }],
});

const sourceDoc = (): DocumentData => ({
  id: 'doc-source',
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: { fontFamily: 'source-font', fontSize: 4 },
  styles: [
    { name: '본문', textStyle: { fontSize: 4 }, paragraphStyle: { lineGap: 1.2 } },
    { name: '제목', textStyle: { fontSize: 8 }, paragraphStyle: {} },
    { name: '강조', type: 'character', textStyle: { fontWeight: 700 } },
  ],
  colors: {
    Black: { c: 0, m: 0, y: 0, k: 255 },
    Red: { c: 0, m: 255, y: 255, k: 0 },
  },
  masters: [
    makeMaster('src-m-a', 'A', '본문 마스터'),
    makeMaster('src-m-b', 'B', '챕터 마스터', { basedOnMasterId: 'src-m-a' }),
  ],
  tocStyles: [tocStyle('src-toc', '목차')],
  crossReferenceFormats: [xrefFormat('src-xref', '형식')],
  lists: [
    { name: 'figure', continueAcrossStories: true },
    { name: 'sourceOnly', continueAcrossBook: true },
  ],
});

const targetDoc = (): DocumentData => ({
  id: 'doc-target',
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: { fontFamily: 'target-font', fontSize: 4 },
  styles: [
    { name: '본문', textStyle: { fontSize: 3 }, paragraphStyle: { lineGap: 1.0 } },
    { name: '대상전용', textStyle: { fontSize: 5 }, paragraphStyle: {} },
    { name: '강조', type: 'character', textStyle: { fontWeight: 400 } },
  ],
  colors: {
    Red: { c: 0, m: 0, y: 0, k: 100 },
    Blue: { c: 255, m: 0, y: 0, k: 0 },
  },
  masters: [makeMaster('tgt-m-a', 'A', '본문 마스터')],
  pages: [makePage('p1', { masterId: 'tgt-m-a' })],
  tocStyles: [
    { id: 'tgt-toc', name: '목차', title: '목차', entries: [{ sourceStyleName: '다른', level: 2 }] },
  ],
  tocInstances: [
    { id: 'toc-1', tocStyleId: 'tgt-toc', storyId: 'story-toc', sourceHash: 'abc' },
  ],
  crossReferenceFormats: [
    { id: 'tgt-xref', name: '형식', buildingBlocks: [{ type: 'fullPara' }] },
  ],
  crossReferences: [
    {
      id: 'xref-1',
      destinationType: 'paragraph',
      targetFrameId: 'tf1',
      targetParagraphIndex: 0,
      formatId: 'tgt-xref',
      lastResolvedText: 'old',
    },
  ],
  lists: [
    { name: 'figure', continueAcrossStories: false },
    { name: 'targetOnly' },
  ],
});

const allOff: BookSyncOptions = {
  paragraphStyles: false,
  characterStyles: false,
  colors: false,
  masters: false,
  tocStyles: false,
  crossReferenceFormats: false,
  lists: false,
  footnoteOptions: false,
  endnoteOptions: false,
};

describe('synchronizeBookDocument — 스타일 소스 동기화', () => {
  it('문단/문자 스타일을 추가·덮어쓰기하고 대상 전용 스타일을 보존한다', () => {
    const { document: synced, report } = synchronizeBookDocument(sourceDoc(), targetDoc(), {});
    const styles = synced.styles ?? [];
    const byKey = new Map(styles.map((s) => [`${s.type === 'character' ? 'c' : 'p'}:${s.name}`, s]));

    // 덮어쓰기
    expect(byKey.get('p:본문')?.textStyle).toEqual({ fontSize: 4 });
    expect(byKey.get('c:강조')?.textStyle).toEqual({ fontWeight: 700 });
    // 추가
    expect(byKey.get('p:제목')?.textStyle).toEqual({ fontSize: 8 });
    // 대상 전용 보존
    expect(byKey.get('p:대상전용')?.textStyle).toEqual({ fontSize: 5 });

    expect(report.added).toContain('paragraphStyle:제목');
    expect(report.updated).toContain('paragraphStyle:본문');
    expect(report.updated).toContain('characterStyle:강조');
    expect(report.added).not.toContain('paragraphStyle:대상전용');
    expect(report.updated).not.toContain('paragraphStyle:대상전용');
  });

  it('CMYK 색상 스와치를 병합한다 (일치 키 덮어쓰기·신규 추가·대상 전용 보존)', () => {
    const { document: synced, report } = synchronizeBookDocument(sourceDoc(), targetDoc(), {});
    expect(synced.colors).toEqual({
      Black: { c: 0, m: 0, y: 0, k: 255 },
      Red: { c: 0, m: 255, y: 255, k: 0 },
      Blue: { c: 255, m: 0, y: 0, k: 0 },
    });
    expect(report.added).toContain('color:Black');
    expect(report.updated).toContain('color:Red');
  });

  it('마스터 동기화 시 prefix 일치 마스터의 기존 id 보존 + basedOnMasterId 리매핑으로 참조 무결성 유지', () => {
    const { document: synced, report } = synchronizeBookDocument(sourceDoc(), targetDoc(), {});
    const masters = synced.masters ?? [];
    const a = masters.find((m) => m.prefix === 'A');
    const b = masters.find((m) => m.prefix === 'B');
    // A는 대상의 기존 id를 보존 → page.masterId 참조가 유효하다
    expect(a?.id).toBe('tgt-m-a');
    expect(synced.pages?.[0]?.masterId).toBe('tgt-m-a');
    expect(masters.some((m) => m.id === 'tgt-m-a')).toBe(true);
    // B는 신규 추가되며 basedOnMasterId가 대상 A의 id로 리매핑된다
    expect(b?.id).toBe('src-m-b');
    expect(b?.basedOnMasterId).toBe('tgt-m-a');
    expect(report.updated).toContain('master:A');
    expect(report.added).toContain('master:B');
  });

  it('tocStyles·crossReferenceFormats 동기화 시 기존 id를 보존해 인스턴스 참조(tocStyleId·formatId)가 깨지지 않는다', () => {
    const { document: synced, report } = synchronizeBookDocument(sourceDoc(), targetDoc(), {});
    expect(synced.tocStyles?.[0]?.id).toBe('tgt-toc');
    expect(synced.tocInstances?.[0]?.tocStyleId).toBe('tgt-toc');
    expect(synced.crossReferenceFormats?.[0]?.id).toBe('tgt-xref');
    expect(synced.crossReferences?.[0]?.formatId).toBe('tgt-xref');
    expect(report.updated).toContain('tocStyle:목차');
    expect(report.updated).toContain('crossReferenceFormat:형식');
  });

  it('목록 옵션을 name 매칭으로 병합하고 대상 전용 목록을 보존한다', () => {
    const { document: synced } = synchronizeBookDocument(sourceDoc(), targetDoc(), {});
    const figure = synced.lists?.find((l) => l.name === 'figure');
    expect(figure?.continueAcrossStories).toBe(true);
    expect(synced.lists?.some((l) => l.name === 'sourceOnly')).toBe(true);
    expect(synced.lists?.some((l) => l.name === 'targetOnly')).toBe(true);
  });

  it('옵션이 false인 항목은 전혀 수정되지 않는다', () => {
    const target = targetDoc();
    const snapshot = structuredClone(target);
    const { document: synced, report } = synchronizeBookDocument(sourceDoc(), target, allOff);
    expect(synced).toEqual(snapshot);
    expect(report.added).toEqual([]);
    expect(report.updated).toEqual([]);
    expect(report.counts).toEqual({ added: 0, updated: 0, unchanged: 0 });
  });

  it('입력 source/target 객체를 변이하지 않는다', () => {
    const source = sourceDoc();
    const target = targetDoc();
    const sourceSnapshot = structuredClone(source);
    const targetSnapshot = structuredClone(target);
    const { document: synced } = synchronizeBookDocument(source, target, {});
    expect(source).toEqual(sourceSnapshot);
    expect(target).toEqual(targetSnapshot);
    expect(synced).not.toBe(target);
  });

  it('synchronizeBook은 소스 문서를 제외한 대상 문서를 동기화하고 변경 문서 ID를 반환한다', () => {
    const source = sourceDoc();
    const target = targetDoc();
    const book: BookData = {
      id: 'book-1',
      name: 'Book',
      documents: [
        { id: 'doc-source', title: '소스', sourceRef: 's.pubx' },
        { id: 'doc-target', title: '대상', sourceRef: 't.pubx' },
      ],
      styleSourceDocumentId: 'doc-source',
    };
    const result = synchronizeBook(
      book,
      new Map([
        ['doc-source', source],
        ['doc-target', target],
      ]),
      {},
    );
    expect(result.changedDocumentIds).toEqual(['doc-target']);
    expect(result.documents.get('doc-source')).toBeUndefined();
    expect(result.reports[0]?.documentId).toBe('doc-target');
    expect(result.documents.get('doc-target')?.id).toBe('doc-target');
  });

  it('이름이 다른 신규 항목을 추가할 때 기존 항목과 id가 충돌하지 않도록 새 id를 할당한다', () => {
    const source = {
      ...sourceDoc(),
      tocStyles: [{ id: 'shared-id', name: '소스목차', title: '목차', entries: [] }],
    } as DocumentData;
    const target = {
      ...targetDoc(),
      tocStyles: [{ id: 'shared-id', name: '기존목차', title: '기존', entries: [] }],
    } as DocumentData;
    const { document: synced } = synchronizeBookDocument(source, target, { tocStyles: true });
    const ids = (synced.tocStyles ?? []).map((s) => s.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it('같은 prefix의 소스 마스터가 여럿이면 이름 일치를 우선해 대상 id를 보존한다', () => {
    const source: DocumentData = {
      ...sourceDoc(),
      masters: [
        makeMaster('src-body', 'A', '본문 마스터', {
          pages: [makePage('src-body-slot', { width: 100 })],
        }),
        makeMaster('src-ch', 'A', '챕터 마스터', {
          pages: [makePage('src-ch-slot', { width: 200 })],
        }),
      ],
    };
    const target: DocumentData = {
      ...targetDoc(),
      masters: [
        // 이름과 prefix가 뒤섞인 순서로 놓여도 이름 기준으로 짝이 맞아야 한다.
        makeMaster('tgt-ch', 'A', '챕터 마스터', {
          pages: [makePage('tgt-ch-slot', { width: 50 })],
        }),
        makeMaster('tgt-body', 'A', '본문 마스터', {
          pages: [makePage('tgt-body-slot', { width: 60 })],
        }),
      ],
    };
    const { document: synced } = synchronizeBookDocument(source, target, {});
    const masters = synced.masters ?? [];
    expect(masters.find((m) => m.name === '본문 마스터')?.id).toBe('tgt-body');
    expect(masters.find((m) => m.name === '챕터 마스터')?.id).toBe('tgt-ch');
    expect(masters.find((m) => m.name === '본문 마스터')?.pages?.[0]?.width).toBe(100);
    expect(masters.find((m) => m.name === '챕터 마스터')?.pages?.[0]?.width).toBe(200);
  });

  it('소스 마스터 집합에 없는 basedOnMasterId 참조는 리매핑하지 않고 제거한다', () => {
    const source: DocumentData = {
      ...sourceDoc(),
      masters: [
        makeMaster('src-m-a', 'A', '본문 마스터'),
        makeMaster('src-m-b', 'B', '댕글링 마스터', { basedOnMasterId: 'ghost' }),
      ],
    };
    const target: DocumentData = {
      ...targetDoc(),
      masters: [makeMaster('tgt-m-a', 'A', '본문 마스터')],
    };
    const { document: synced } = synchronizeBookDocument(source, target, {});
    const b = (synced.masters ?? []).find((m) => m.prefix === 'B');
    expect(b?.id).toBe('src-m-b');
    expect('basedOnMasterId' in (b ?? {})).toBe(false);
  });

  it('prefix가 있는 소스 마스터는 다른 prefix의 타깃을 이름으로 덮어쓰지 않고 신규 추가한다', () => {
    const source: DocumentData = {
      ...sourceDoc(),
      masters: [
        makeMaster('src-body', 'A', 'Body'),
        makeMaster('src-intro', 'A', 'Intro'),
      ],
    };
    const target: DocumentData = {
      ...targetDoc(),
      masters: [
        makeMaster('tgt-a-body', 'A', 'Body'),
        makeMaster('tgt-b-intro', 'B', 'Intro'),
      ],
    };
    const { document: synced } = synchronizeBookDocument(source, target, {});
    const masters = synced.masters ?? [];
    // prefix B/Intro 타깃은 보존된다(소스 A/Intro가 덮어쓰지 않는다).
    const bIntro = masters.find((m) => m.id === 'tgt-b-intro');
    expect(bIntro?.prefix).toBe('B');
    expect(bIntro?.name).toBe('Intro');
    // 소스 A/Intro는 신규 마스터로 추가된다.
    const aIntro = masters.find((m) => m.prefix === 'A' && m.name === 'Intro');
    expect(aIntro?.id).toBe('src-intro');
    // A/Body는 기존 타깃 id를 보존한다.
    expect(masters.find((m) => m.prefix === 'A' && m.name === 'Body')?.id).toBe('tgt-a-body');
  });

  it('빈 prefix 소스 마스터는 prefix가 있는 타깃을 이름으로 덮어쓰지 않고 신규 추가한다', () => {
    const source: DocumentData = {
      ...sourceDoc(),
      masters: [makeMaster('src-noprefix', '', 'Body')],
    };
    const target: DocumentData = {
      ...targetDoc(),
      masters: [makeMaster('tgt-a-body', 'A', 'Body')],
    };
    const { document: synced } = synchronizeBookDocument(source, target, {});
    const masters = synced.masters ?? [];
    // prefix A/Body 타깃은 보존된다(빈 prefix 소스가 이름으로 덮어쓰지 않는다).
    expect(masters.find((m) => m.id === 'tgt-a-body')?.prefix).toBe('A');
    // 빈 prefix Body는 신규 마스터로 추가된다.
    const added = masters.find((m) => m.prefix === '' && m.name === 'Body');
    expect(added?.id).toBe('src-noprefix');
  });
});

describe('resolveBookStyleSourceId — 단일 소스 규칙', () => {
  const baseBook: BookData = {
    id: 'book-1',
    name: 'Book',
    documents: [
      { id: 'd1', title: 'D1', sourceRef: 'd1.pubx' },
      { id: 'd2', title: 'D2', sourceRef: 'd2.pubx' },
    ],
  };

  it('styleSourceDocumentId가 멤버면 그 값을 반환한다', () => {
    expect(resolveBookStyleSourceId({ ...baseBook, styleSourceDocumentId: 'd2' })).toBe('d2');
  });

  it('styleSourceDocumentId가 멤버가 아니면 첫 문서로 폴백한다', () => {
    expect(resolveBookStyleSourceId({ ...baseBook, styleSourceDocumentId: 'gone' })).toBe('d1');
    expect(resolveBookStyleSourceId(baseBook)).toBe('d1');
  });

  it('문서가 없으면 null을 반환한다', () => {
    expect(resolveBookStyleSourceId({ ...baseBook, documents: [] })).toBeNull();
  });
});

describe('synchronizeBookDocument — InkManager per-ink merge and color DAG safety', () => {
  it('merges inkManager scalars from source and preserves target-only per-ink overrides', () => {
    const source: DocumentData = {
      ...sourceDoc(),
      inkManager: {
        allSpotsToProcess: false,
        overprintBlack100: true,
        defaultOverprintMode: 1,
        inks: {
          BrandGold: { convertToProcess: true, printingOrder: 1 },
        },
      },
    };
    const target: DocumentData = {
      ...targetDoc(),
      inkManager: {
        allSpotsToProcess: true,
        useStandardLabValues: false,
        inks: {
          PlacedSpot: { aliasTo: 'BrandGold', solidity: 0.8 },
          BrandGold: { printingOrder: 9, aliasTo: 'OldName' },
        },
      },
    };

    const { document: synced, report } = synchronizeBookDocument(source, target, {});
    expect(synced.inkManager).toEqual({
      allSpotsToProcess: false,
      useStandardLabValues: false,
      overprintBlack100: true,
      defaultOverprintMode: 1,
      inks: {
        PlacedSpot: { aliasTo: 'BrandGold', solidity: 0.8 },
        BrandGold: { aliasTo: 'OldName', convertToProcess: true, printingOrder: 1 },
      },
    });
    expect(report.updated).toContain('color:inkManager');
  });

  it('throws when merged colors introduce a tint/mixed-ink cycle', () => {
    const source: DocumentData = {
      ...sourceDoc(),
      colors: {
        A: { kind: 'tint', parentName: 'B', tint: 50 },
      },
    };
    const target: DocumentData = {
      ...targetDoc(),
      colors: {
        B: { kind: 'tint', parentName: 'A', tint: 50 },
      },
    };
    expect(() => synchronizeBookDocument(source, target, {})).toThrow(
      'Book sync color cycle detected involving swatch',
    );
  });

  it('ignores explicit undefined source ink overrides instead of erasing target settings', () => {
    const source: DocumentData = {
      ...sourceDoc(),
      inkManager: {
        inks: {
          SpotA: undefined as unknown as { solidity: number },
        },
      },
    };
    const target: DocumentData = {
      ...targetDoc(),
      inkManager: {
        inks: {
          SpotA: { solidity: 0.8 },
        },
      },
    };
    const { document: synced } = synchronizeBookDocument(source, target, {});
    expect(synced.inkManager?.inks?.SpotA).toEqual({ solidity: 0.8 });
  });

  it('cleans aliasTo references pointing to demoted or invalid color entries while keeping external placed spots', () => {
    const source: DocumentData = {
      ...sourceDoc(),
      inkManager: {
        inks: {},
      },
    };
    const target: DocumentData = {
      ...targetDoc(),
      colors: {
        ...targetDoc().colors,
        DeletedSwatch: {
          kind: 'base',
          colorType: 'process',
          colorModel: 'cmyk',
          cmyk: { c: 0, m: 0, y: 0, k: 0 },
        },
      },
      inkManager: {
        inks: {
          PlacedSpot: { aliasTo: 'DeletedSwatch', solidity: 0.8 },
          PlacedExternal: { aliasTo: 'ExternalSpot' },
        },
      },
    };
    const { document: synced } = synchronizeBookDocument(source, target, {});
    expect(synced.inkManager?.inks?.PlacedSpot).toEqual({ solidity: 0.8 });
    expect(synced.inkManager?.inks?.PlacedExternal).toEqual({ aliasTo: 'ExternalSpot' });
  });

  it('normalizes a newly added inkManager by omitting undefined inks, dangling aliases, and duplicate undefined color keys', () => {
    const source: DocumentData = {
      ...sourceDoc(),
      colors: {
        ...sourceDoc().colors,
        MissingSwatch: {
          kind: 'base',
          colorType: 'process',
          colorModel: 'cmyk',
          cmyk: { c: 0, m: 0, y: 0, k: 0 },
        },
      },
      inkManager: {
        inks: {
          SpotA: { aliasTo: 'MissingSwatch', solidity: 0.5 },
          SpotB: undefined as unknown as { solidity: number },
        },
      },
    };
    const target: DocumentData = {
      ...targetDoc(),
      inkManager: undefined,
    };
    const { document: firstDoc, report: firstReport } = synchronizeBookDocument(source, target, {});
    expect(firstReport.added).toContain('color:inkManager');
    expect(firstDoc.inkManager).toEqual({
      inks: { SpotA: { solidity: 0.5 } },
    });
    const { document: secondDoc, report: secondReport } = synchronizeBookDocument(source, firstDoc, {});
    expect(secondReport.updated).not.toContain('color:inkManager');
    expect(secondReport.unchanged).toContain('color:inkManager');
    expect(secondDoc.inkManager).toEqual(firstDoc.inkManager);

    const deletedColorTarget: DocumentData = {
      ...targetDoc(),
      colors: {
        ...targetDoc().colors,
        DeletedSwatch: undefined as unknown as { c: number; m: number; y: number; k: number },
      },
      inkManager: {
        inks: {
          PlacedSpot: { aliasTo: 'DeletedSwatch', solidity: 0.8 },
        },
      },
    };
    const { document: cleanedDoc } = synchronizeBookDocument(
      { ...sourceDoc(), inkManager: { inks: {} } },
      deletedColorTarget,
      {},
    );
    expect(cleanedDoc.inkManager?.inks?.PlacedSpot).toEqual({ solidity: 0.8 });
  });

  it('breaks self-referencing and multi-node inkManager alias cycles deterministically', () => {
    const selfSource: DocumentData = {
      ...sourceDoc(),
      inkManager: {
        inks: {
          SpotA: { aliasTo: 'SpotA', solidity: 0.5 },
        },
      },
    };
    const { document: selfDoc } = synchronizeBookDocument(
      selfSource,
      { ...targetDoc(), inkManager: undefined },
      {},
    );
    expect(selfDoc.inkManager?.inks?.SpotA).toEqual({ solidity: 0.5 });

    const twoNodeSource: DocumentData = {
      ...sourceDoc(),
      inkManager: {
        inks: {
          SpotB: { aliasTo: 'SpotA' },
        },
      },
    };
    const twoNodeTarget: DocumentData = {
      ...targetDoc(),
      inkManager: {
        inks: {
          SpotA: { aliasTo: 'SpotB' },
        },
      },
    };
    const { document: twoNodeDoc } = synchronizeBookDocument(twoNodeSource, twoNodeTarget, {});
    expect(twoNodeDoc.inkManager?.inks?.SpotA).toEqual({ aliasTo: 'SpotB' });
    expect(twoNodeDoc.inkManager?.inks?.SpotB?.aliasTo).toBeUndefined();

    const threeNodeSource: DocumentData = {
      ...sourceDoc(),
      inkManager: {
        inks: {
          SpotA: { aliasTo: 'SpotB' },
          SpotB: { aliasTo: 'SpotC' },
          SpotC: { aliasTo: 'SpotA' },
        },
      },
    };
    const { document: threeNodeDoc } = synchronizeBookDocument(
      threeNodeSource,
      { ...targetDoc(), inkManager: undefined },
      {},
    );
    expect(threeNodeDoc.inkManager?.inks?.SpotA).toEqual({ aliasTo: 'SpotB' });
    expect(threeNodeDoc.inkManager?.inks?.SpotB).toEqual({ aliasTo: 'SpotC' });
    expect(threeNodeDoc.inkManager?.inks?.SpotC?.aliasTo).toBeUndefined();
  });

  it('merges per-ink overrides field-by-field instead of replacing the whole target entry', () => {
    const source: DocumentData = {
      ...sourceDoc(),
      inkManager: {
        inks: {
          SpotA: { solidity: 0.7 },
        },
      },
    };
    const target: DocumentData = {
      ...targetDoc(),
      colors: {
        ...targetDoc().colors,
        SpotB: {
          kind: 'base',
          colorType: 'spot',
          colorModel: 'cmyk',
          cmyk: { c: 0, m: 0, y: 0, k: 255 },
          spotName: 'SpotB',
        },
      },
      inkManager: {
        inks: {
          SpotA: { aliasTo: 'SpotB', solidity: 0.9 },
        },
      },
    };
    const { document: synced } = synchronizeBookDocument(source, target, {});
    expect(synced.inkManager?.inks?.SpotA).toEqual({ aliasTo: 'SpotB', solidity: 0.7 });
  });

  it('ignores explicit undefined source ink fields and preserves target fields', () => {
    const source: DocumentData = {
      ...sourceDoc(),
      inkManager: {
        inks: {
          SpotA: { aliasTo: undefined, solidity: 0.7 } as unknown as {
            aliasTo?: string;
            solidity: number;
          },
        },
      },
    };
    const target: DocumentData = {
      ...targetDoc(),
      colors: {
        ...targetDoc().colors,
        SpotB: {
          kind: 'base',
          colorType: 'spot',
          colorModel: 'cmyk',
          cmyk: { c: 0, m: 0, y: 0, k: 255 },
          spotName: 'SpotB',
        },
      },
      inkManager: {
        inks: {
          SpotA: { aliasTo: 'SpotB', solidity: 0.9 },
        },
      },
    };
    const { document: synced } = synchronizeBookDocument(source, target, {});
    expect(synced.inkManager?.inks?.SpotA).toEqual({ aliasTo: 'SpotB', solidity: 0.7 });
  });

  it('treats empty ink maps as unchanged without reporting drift', () => {
    const base: DocumentData = {
      id: 'd',
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
    };
    const source: DocumentData = { ...base, id: 'source', inkManager: { inks: {} } };
    const target: DocumentData = { ...base, id: 'target', inkManager: { inks: {} } };
    const book: BookData = {
      id: 'book-empty-inks',
      name: 'Book',
      documents: [
        { id: 'source', title: 'Source', sourceRef: 's.pubx' },
        { id: 'target', title: 'Target', sourceRef: 't.pubx' },
      ],
      styleSourceDocumentId: 'source',
    };
    const docsById = new Map([
      ['source', source],
      ['target', target],
    ]);

    const drift = detectBookSyncDrift(book, docsById, {});
    expect(drift.driftedDocumentIds).toEqual([]);
    expect(drift.documents[0]?.items).toEqual([]);

    const { document: synced, report } = synchronizeBookDocument(source, target, {});
    expect(report.unchanged).toContain('color:inkManager');
    expect(report.updated).not.toContain('color:inkManager');
    expect(synced.inkManager).toEqual({ inks: {} });
  });

  it('cleans non-ink system swatch aliasTo targets during sync', () => {
    for (const invalidTarget of ['[None]', '[Paper]', '[Registration]', '[Black]', 'All', 'None']) {
      const source: DocumentData = {
        ...sourceDoc(),
        inkManager: { inks: {} },
      };
      const target: DocumentData = {
        ...targetDoc(),
        inkManager: {
          inks: {
            SpotB: { aliasTo: invalidTarget },
          },
        },
      };
      const { document: synced } = synchronizeBookDocument(source, target, {});
      expect(synced.inkManager?.inks?.SpotB?.aliasTo).toBeUndefined();
    }
  });

  const minimalSyncDoc = (id: string): DocumentData => ({
    id,
    width: 210,
    height: 297,
    columns: 1,
    gap: 0,
    paragraphStyle: {},
    textStyle: {},
  });

  it('prunes a dangling alias ink entry once it becomes empty', () => {
    const source: DocumentData = {
      ...minimalSyncDoc('source'),
      inkManager: { inks: {} },
    };
    const target: DocumentData = {
      ...minimalSyncDoc('target'),
      colors: {
        Missing: {
          kind: 'base',
          colorType: 'process',
          colorModel: 'cmyk',
          cmyk: { c: 0, m: 0, y: 0, k: 0 },
        },
      },
      inkManager: { inks: { SpotA: { aliasTo: 'Missing' } } },
    };
    const { document: synced } = synchronizeBookDocument(source, target, {});
    expect(synced.inkManager).toBeUndefined();
  });

  it('prunes chained dangling alias ink entries to a fixpoint', () => {
    const source: DocumentData = {
      ...minimalSyncDoc('source'),
      colors: {
        SpotA: {
          kind: 'base',
          colorType: 'process',
          colorModel: 'cmyk',
          cmyk: { c: 0, m: 100, y: 100, k: 0 },
        },
        Missing: {
          kind: 'base',
          colorType: 'process',
          colorModel: 'cmyk',
          cmyk: { c: 0, m: 0, y: 0, k: 0 },
        },
      },
      inkManager: { inks: {} },
    };
    const target: DocumentData = {
      ...minimalSyncDoc('target'),
      colors: {
        SpotA: {
          kind: 'base',
          colorType: 'spot',
          colorModel: 'cmyk',
          cmyk: { c: 0, m: 100, y: 100, k: 0 },
          spotName: 'SpotA',
        },
      },
      inkManager: {
        inks: {
          SpotA: { aliasTo: 'Missing' },
          SpotB: { aliasTo: 'SpotA' },
        },
      },
    };
    const { document: synced } = synchronizeBookDocument(source, target, {});
    expect(synced.inkManager).toBeUndefined();
  });

  it('keeps remaining ink fields after pruning a dangling alias', () => {
    const source: DocumentData = {
      ...minimalSyncDoc('source'),
      inkManager: { inks: {} },
    };
    const target: DocumentData = {
      ...minimalSyncDoc('target'),
      colors: {
        Missing: {
          kind: 'base',
          colorType: 'process',
          colorModel: 'cmyk',
          cmyk: { c: 0, m: 0, y: 0, k: 0 },
        },
      },
      inkManager: { inks: { SpotA: { aliasTo: 'Missing', solidity: 0.7 } } },
    };
    const { document: synced } = synchronizeBookDocument(source, target, {});
    expect(synced.inkManager).toEqual({ inks: { SpotA: { solidity: 0.7 } } });
  });

  it('cleans aliasTo targets that resolve to tint or mixed-ink swatches', () => {
    const source: DocumentData = {
      ...sourceDoc(),
      colors: {
        ...sourceDoc().colors,
        TintB: { kind: 'tint', parentName: 'SpotB', tint: 50 },
        MixB: {
          kind: 'mixed-ink',
          components: [{ name: 'SpotB', type: 'spot', tint: 50 }],
        },
      },
      inkManager: {
        inks: {
          SpotX: { aliasTo: 'TintB', solidity: 0.7 },
          SpotY: { aliasTo: 'MixB', solidity: 0.6 },
        },
      },
    };
    const { document: synced } = synchronizeBookDocument(
      source,
      { ...targetDoc(), inkManager: undefined },
      {},
    );
    expect(synced.inkManager?.inks?.SpotX).toEqual({ solidity: 0.7 });
    expect(synced.inkManager?.inks?.SpotY).toEqual({ solidity: 0.6 });
  });

  it('keeps PDF process colorant aliasTo targets and removes custom base process swatch targets', () => {
    const source: DocumentData = {
      ...sourceDoc(),
      colors: {
        ...sourceDoc().colors,
        ProcessBlue: {
          kind: 'base',
          colorType: 'process',
          colorModel: 'cmyk',
          cmyk: { c: 255, m: 0, y: 0, k: 0 },
        },
      },
      inkManager: {
        inks: {
          SpotX: { aliasTo: 'ProcessBlue' },
          SpotY: { aliasTo: 'Cyan' },
        },
      },
    };
    const { document: synced } = synchronizeBookDocument(
      source,
      { ...targetDoc(), inkManager: undefined },
      {},
    );
    expect(synced.inkManager?.inks?.SpotX).toBeUndefined();
    expect(synced.inkManager?.inks?.SpotY?.aliasTo).toBe('Cyan');
  });

  it('removes reserved aliasTo targets and strips reserved PDF ink keys from inkManager', () => {
    const source: DocumentData = {
      ...sourceDoc(),
      inkManager: {
        inks: {
          All: { solidity: 0.5 },
          SpotB: { aliasTo: 'All', solidity: 0.7 },
        },
      },
    };
    const target: DocumentData = {
      ...targetDoc(),
      inkManager: undefined,
    };
    const { document: synced } = synchronizeBookDocument(source, target, {});
    expect(synced.inkManager?.inks?.SpotB).toEqual({ solidity: 0.7 });
    expect(synced.inkManager?.inks?.All).toBeUndefined();
  });

  it('excludes PDF reserved names from valid color alias targets even when defined in colors', () => {
    const source: DocumentData = {
      ...sourceDoc(),
      colors: {
        ...sourceDoc().colors,
        All: {
          kind: 'base',
          colorType: 'spot',
          colorModel: 'cmyk',
          cmyk: { c: 0, m: 0, y: 0, k: 255 },
        },
        None: {
          kind: 'base',
          colorType: 'spot',
          colorModel: 'cmyk',
          cmyk: { c: 0, m: 0, y: 0, k: 255 },
        },
      },
      inkManager: {
        inks: {
          SpotX: { aliasTo: 'All', solidity: 0.6 },
          SpotY: { aliasTo: 'None', solidity: 0.4 },
        },
      },
    };
    const { document: synced } = synchronizeBookDocument(
      source,
      { ...targetDoc(), inkManager: undefined },
      {},
    );
    expect(synced.inkManager?.inks?.SpotX).toEqual({ solidity: 0.6 });
    expect(synced.inkManager?.inks?.SpotY).toEqual({ solidity: 0.4 });
  });

  it("skips forbidden color-map keys during book color synchronization (WU-13.1-08)", () => {
    const source: DocumentData = {
      ...sourceDoc(),
      colors: JSON.parse(
        '{"__proto__":{"c":0,"m":0,"y":0,"k":100},"SpotA":{"c":0,"m":255,"y":0,"k":0}}',
      ) as NonNullable<DocumentData["colors"]>,
    };
    const target: DocumentData = {
      ...targetDoc(),
      colors: JSON.parse(
        '{"constructor":{"c":0,"m":0,"y":0,"k":100},"SpotA":{"c":0,"m":255,"y":0,"k":0}}',
      ) as NonNullable<DocumentData["colors"]>,
    };
    const { document: synced } = synchronizeBookDocument(source, target, {});
    const colors = synced.colors ?? {};
    expect(Object.getPrototypeOf(colors)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(colors, "__proto__")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(colors, "constructor")).toBe(false);
    expect(colors.SpotA).toEqual({ c: 0, m: 255, y: 0, k: 0 });
  });

  it("skips __proto__/constructor/prototype ink keys and uses own-property lookup (WU-13-09)", () => {
    const source: DocumentData = {
      ...sourceDoc(),
      inkManager: {
        inks: JSON.parse(
          '{"__proto__":{"solidity":0.5},"constructor":{"solidity":0.4},"SpotA":{"solidity":0.7}}',
        ) as Record<string, { solidity: number }>,
      },
    };
    const target: DocumentData = {
      ...targetDoc(),
      inkManager: {
        inks: JSON.parse(
          '{"prototype":{"solidity":0.3},"SpotA":{"solidity":0.2}}',
        ) as Record<string, { solidity: number }>,
      },
    };
    const { document: synced } = synchronizeBookDocument(source, target, {});
    const inks = synced.inkManager?.inks ?? {};
    expect(Object.getPrototypeOf(inks)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(inks, "__proto__")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(inks, "constructor")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(inks, "prototype")).toBe(false);
    expect(inks.SpotA).toEqual({ solidity: 0.7 });
  });

  it("P49 matrix D: avoids phantom empty inkManager drift and cleans mixed-ink on spot->process demotion", () => {
    const base = targetDoc();
    const source: DocumentData = {
      ...base,
      colors: undefined,
      inkManager: {
        inks: {
          "[Paper]": { printingOrder: 1 },
        },
      },
    };
    const target: DocumentData = {
      ...base,
      colors: undefined,
    };
    const { document: synced, report } = synchronizeBookDocument(source, target, { colors: true });
    expect(synced.inkManager).toBeUndefined();
    expect(report.counts.added).toBe(0);
    expect(report.counts.updated).toBe(0);

    const demoteSource: DocumentData = {
      ...sourceDoc(),
      colors: {
        SpotA: {
          kind: "base",
          colorType: "process",
          colorModel: "cmyk",
          cmyk: { c: 0, m: 100, y: 100, k: 0 },
        },
      },
    };
    const demoteTarget: DocumentData = {
      ...targetDoc(),
      colors: {
        SpotA: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 0, m: 100, y: 100, k: 0 },
          spotName: "SpotA",
        },
        MixOnlyA: {
          kind: "mixed-ink",
          components: [{ name: "SpotA", type: "spot", tint: 50 }],
        },
      },
    };
    const { document: demoted } = synchronizeBookDocument(demoteSource, demoteTarget, {
      colors: true,
    });
    expect(demoted.colors?.SpotA).toEqual({ c: 0, m: 100, y: 100, k: 0 });
    expect(demoted.colors?.MixOnlyA).toBeUndefined();
  });
});

describe("P50 matrix D: book-sync mixedInkGroups cleanup, empty inkManager convergence, and cycle parity", () => {
  it("D-01 (M-04): cleans target.mixedInkGroups even when source.mixedInkGroups is undefined, then converges to 0 drift", () => {
    const base = targetDoc();
    const source: DocumentData = {
      ...base,
      colors: {
        SpotA: {
          kind: "base",
          colorType: "process",
          colorModel: "cmyk",
          cmyk: { c: 0, m: 100, y: 100, k: 0 },
        },
      },
      mixedInkGroups: undefined,
    };
    const target: DocumentData = {
      ...base,
      colors: {
        SpotA: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 0, m: 100, y: 100, k: 0 },
          spotName: "SpotA",
        },
      },
      mixedInkGroups: [
        {
          id: "g1",
          name: "G1",
          inks: [{ name: "SpotA", type: "spot", initialPct: 20, repeat: 1, incrementPct: 20 }],
        },
      ],
    };
    const book = {
      id: "b1",
      title: "Book",
      styleSourceDocumentId: "src",
      documents: [
        { id: "src", name: "Source" },
        { id: "tgt", name: "Target" },
      ],
    } as never;
    const beforeDrift = detectBookSyncDrift(
      book,
      new Map([
        ["src", source],
        ["tgt", target],
      ]),
      { colors: true },
    );
    expect(beforeDrift.driftedDocumentIds).toContain("tgt");

    const { document: synced } = synchronizeBookDocument(source, target, { colors: true });
    expect(synced.mixedInkGroups).toBeUndefined();

    const afterDrift = detectBookSyncDrift(
      book,
      new Map([
        ["src", source],
        ["tgt", synced],
      ]),
      { colors: true },
    );
    expect(afterDrift.driftedDocumentIds).toEqual([]);
  });

  it("D-02 (M-04): preserves valid target.mixedInkGroups untouched when source.mixedInkGroups is undefined", () => {
    const base = targetDoc();
    const targetGroups = [
      {
        id: "g1",
        name: "G1",
        inks: [
          {
            name: "SpotA",
            type: "spot" as const,
            initialPct: 20,
            repeat: 1,
            incrementPct: 20,
          },
        ],
      },
    ];
    const spotDef = {
      kind: "base" as const,
      colorType: "spot" as const,
      colorModel: "cmyk" as const,
      cmyk: { c: 0, m: 100, y: 100, k: 0 },
      spotName: "SpotA",
    };
    const source: DocumentData = { ...base, colors: { SpotA: spotDef }, mixedInkGroups: undefined };
    const target: DocumentData = { ...base, colors: { SpotA: spotDef }, mixedInkGroups: targetGroups };
    const { document: synced } = synchronizeBookDocument(source, target, { colors: true });
    expect(synced.mixedInkGroups).toEqual(targetGroups);
  });

  it("D-03 (M-03): converges target.inkManager that becomes empty after sanitization to undefined", () => {
    const base = targetDoc();
    const source: DocumentData = {
      ...base,
      colors: undefined,
      inkManager: { inks: { "[Paper]": { printingOrder: 1 } } },
    };
    const target: DocumentData = {
      ...base,
      colors: undefined,
      inkManager: { inks: { "[Paper]": { printingOrder: 1 } } },
    };
    const { document: synced } = synchronizeBookDocument(source, target, { colors: true });
    expect(synced.inkManager).toBeUndefined();
  });

  it("D-04 (M-05): throws consistently on tint cycle across synchronizeBookDocument, synchronizeBook, and detectBookSyncDrift", () => {
    const base = targetDoc();
    const source: DocumentData = {
      ...base,
      colors: {
        TintA: { kind: "tint", parentName: "TintB", tint: 50 },
      },
    };
    const target: DocumentData = {
      ...base,
      colors: {
        TintB: { kind: "tint", parentName: "TintA", tint: 50 },
      },
    };
    const book = {
      id: "b1",
      title: "Book",
      styleSourceDocumentId: "src",
      documents: [
        { id: "src", name: "Source" },
        { id: "tgt", name: "Target" },
      ],
    } as never;
    const docs = new Map([
      ["src", source],
      ["tgt", target],
    ]);
    expect(() => synchronizeBookDocument(source, target, { colors: true })).toThrow(/cycle/i);
    expect(() => synchronizeBook(book, docs, { colors: true })).toThrow(/cycle/i);
    expect(() => detectBookSyncDrift(book, docs, { colors: true })).toThrow(/cycle/i);
  });

  it("D-05: drops phantom added event when an invalid new source group is cleaned (Patch 51 / P1C-04)", () => {
    const base = targetDoc();
    const source: DocumentData = {
      ...base,
      colors: {
        SpotA: {
          kind: "base",
          colorType: "process",
          colorModel: "cmyk",
          cmyk: { c: 0, m: 100, y: 100, k: 0 },
        },
      },
      mixedInkGroups: [
        {
          id: "g-invalid",
          name: "Invalid",
          inks: [{ name: "SpotA", type: "spot", initialPct: 20, repeat: 1, incrementPct: 20 }],
        },
      ],
    };
    const target: DocumentData = { ...base, colors: {}, mixedInkGroups: undefined };
    const { document: synced, report } = synchronizeBookDocument(source, target, { colors: true });
    expect(synced.mixedInkGroups).toBeUndefined();
    const gEvents = [...report.added, ...report.updated, ...report.unchanged].filter((k) =>
      k.includes("mixedInkGroup:g-invalid"),
    );
    expect(gEvents).toHaveLength(0);
  });
});
