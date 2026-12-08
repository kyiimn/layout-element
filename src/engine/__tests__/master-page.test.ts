import { describe, expect, it, vi } from 'vitest';
import {
  type DocumentData,
  type FrameData,
  type MasterPageData,
  type PageData,
} from '@/types';
import { normalizeDocumentData } from '../document-normalize';
import { DocumentEngine } from '../document-engine';
import { PageEngine } from '../page-engine';
import { FontLoaderEngineImpl } from '../font-loader-engine';
import { ColorRegistryEngineImpl } from '../color-registry-engine';
import { collectEffectiveMasterFramesForSlot, projectMasterFramesForPage } from '../master-resolver';
import { resolvePageEffectiveSections } from '../page-order';
import { inlineToPlain, mergeAdjacentSameStyle, plainToInline, runMapFromContent } from '@/edit/run-map';

const createResources = () => ({
  font: FontLoaderEngineImpl.create(),
  color: ColorRegistryEngineImpl.create(),
});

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

const buildDocEngine = async (docData: DocumentData): Promise<DocumentEngine> => {
  const { font, color } = createResources();
  await font.init([{ family: 'sans-serif', ttfFilename: '', base64Data: '' }]);
  color.init({
    '#eeeeee': { c: 0, m: 0, y: 0, k: 10 },
    '#00ff00': { c: 100, m: 0, y: 100, k: 0 },
    '#ff0000': { c: 0, m: 100, y: 100, k: 0 },
  });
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

describe('Master Page & Dynamic Text Variables (Engine)', () => {
  it('1. Byte-Identity: 마스터/섹션/변수 미사용 문서는 normalizeDocumentData 및 extractData 왕복 시 신규 키를 방출하지 않는다', async () => {
    const original: DocumentData = {
      width: 210,
      height: 297,
      columns: 2,
      gap: 5,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      pageStart: 'right',
      spreadPages: 1,
      pages: [
        makePage('p1', [
          {
            id: 'f1',
            type: 'frame',
            left: 0,
            top: 0,
            width: 1,
            height: 10,
            position: 'static',
            zIndex: 0,
            role: 'none',
            paddingTop: 0,
            paddingRight: 0,
            paddingBottom: 0,
            paddingLeft: 0,
            borderTopWidth: 0,
            borderBottomWidth: 0,
            borderLeftWidth: 0,
            borderRightWidth: 0,
            borderStyle: 'solid',
            backgroundOpacity: 1,
            priority: 0,
            children: {
              type: 'text-frame',
              id: 'tf1',
              content: ['hello ', { content: 'world', textInlineStyle: { fontWeight: 700 } }],
              column: [100],
              gap: [],
              paragraphStyle: {},
              textStyle: {},
              textWrapMode: 'bounding-box',
              zIndex: 0,
            },
          },
        ]),
      ],
    };

    const normalized = normalizeDocumentData(original);
    expect('masters' in normalized).toBe(false);
    expect('defaultMasterId' in normalized).toBe(false);
    expect('masterId' in normalized.pages[0]!).toBe(false);
    expect('overriddenMasterFrameIds' in normalized.pages[0]!).toBe(false);
    expect('sectionName' in normalized.pages[0]!).toBe(false);

    const engine = await buildDocEngine(normalized);
    const extracted = engine.extractData;
    expect('masters' in extracted).toBe(false);
    expect('masterId' in extracted.pages![0]!).toBe(false);
    expect('overriddenMasterFrameIds' in extracted.pages![0]!).toBe(false);
    expect('sectionName' in extracted.pages![0]!).toBe(false);
    expect(extracted.pages![0]!.children!.length).toBe(1);
  });

  it('2. 좌/우 슬롯 매칭 및 다단계 상속(basedOnMasterId)', async () => {
    const masterA: MasterPageData = {
      id: 'm-a',
      prefix: 'A',
      name: '기본 마스터',
      pages: [
        makePage('ma-left', [
          { id: 'a-left-bg', type: 'frame', position: 'absolute', left: 10, top: 10, width: 40, height: 20, zIndex: 0 },
        ]),
        makePage('ma-right', [
          { id: 'a-right-bg', type: 'frame', position: 'absolute', left: 160, top: 10, width: 40, height: 20, zIndex: 0 },
        ]),
      ],
    };
    const masterB: MasterPageData = {
      id: 'm-b',
      prefix: 'B',
      name: '챕터 마스터',
      basedOnMasterId: 'm-a',
      pages: [
        makePage('mb-left', [
          { id: 'b-left-badge', type: 'frame', position: 'absolute', left: 10, top: 40, width: 30, height: 10, zIndex: 1 },
        ], { overriddenMasterFrameIds: ['a-left-bg'] }),
        makePage('mb-right', [
          { id: 'b-right-badge', type: 'frame', position: 'absolute', left: 160, top: 40, width: 30, height: 10, zIndex: 1 },
        ]),
      ],
    };

    const doc: DocumentData = {
      width: 210,
      height: 297,
      columns: 2,
      gap: 5,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      spreadPages: 2,
      pageStart: 'right',
      masters: [masterA, masterB],
      pages: [
        makePage('p1', [], { masterId: 'm-b' }), // pageStart: 'right' → pos 1 (우측)
        makePage('p2', [], { masterId: 'm-b' }), // pos 0 (좌측)
        makePage('p3', [], { masterId: 'm-a' }), // pos 1 (우측)
      ],
    };

    const engine = await buildDocEngine(doc);
    const p1Projected = engine.pageEngines[0]!.masterProjectedEngines.map((e) => e.data.masterOriginId);
    const p2Projected = engine.pageEngines[1]!.masterProjectedEngines.map((e) => e.data.masterOriginId);
    const p3Projected = engine.pageEngines[2]!.masterProjectedEngines.map((e) => e.data.masterOriginId);

    // 1면(우측): A의 우측 + B의 우측
    expect(p1Projected).toEqual(['a-right-bg', 'b-right-badge']);
    // 2면(좌측): A의 좌측(a-left-bg는 B 좌측 슬롯에서 override 제외됨) + B의 좌측
    expect(p2Projected).toEqual(['b-left-badge']);
    // 3면(우측): A의 우측만
    expect(p3Projected).toEqual(['a-right-bg']);
  });

  it('3. 순환 참조 방어: basedOnMasterId 사이클을 정규화에서 치유하고 resolveMasterChain이 무한 루프에 빠지지 않는다', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const doc: DocumentData = {
      width: 210,
      height: 297,
      columns: 2,
      gap: 5,
      paragraphStyle: {},
      textStyle: {},
      masters: [
        { id: 'm1', prefix: 'A', name: 'M1', basedOnMasterId: 'm2', pages: [makePage('s1')] },
        { id: 'm2', prefix: 'B', name: 'M2', basedOnMasterId: 'm1', pages: [makePage('s2')] },
      ],
      pages: [makePage('p1', [], { masterId: 'm1' })],
    };

    const normalized = normalizeDocumentData(doc);
    expect(warnSpy).toHaveBeenCalled();
    const m1 = normalized.masters?.find((m) => m.id === 'm1');
    const m2 = normalized.masters?.find((m) => m.id === 'm2');
    // 둘 중 하나는 basedOnMasterId가 제거되어 사이클이 끊어져야 한다
    expect(m1?.basedOnMasterId === undefined || m2?.basedOnMasterId === undefined).toBe(true);

    const projected = projectMasterFramesForPage({
      pageId: 'p1',
      masterId: 'm1',
      overriddenMasterFrameIds: undefined,
      slotPos: 0,
      masters: normalized.masters ?? [],
    });
    expect(Array.isArray(projected)).toBe(true);
    warnSpy.mockRestore();
  });

  it('4. Underlay/Overlay Z-Order 및 단방향 텍스트 회피', async () => {
    const master: MasterPageData = {
      id: 'm1',
      prefix: 'A',
      name: '레이어 테스트',
      pages: [
        makePage('ms1', [
          {
            id: 'm-underlay',
            type: 'frame',
            position: 'absolute',
            left: 10,
            top: 10,
            width: 50,
            height: 20,
            zIndex: 10,
            masterLayer: 'underlay',
            backgroundColor: '#eeeeee',
          },
          {
            id: 'm-overlay',
            type: 'frame',
            position: 'absolute',
            left: 10,
            top: 10,
            width: 50,
            height: 20,
            zIndex: 0,
            masterLayer: 'overlay',
            backgroundColor: '#ff0000',
          },
          {
            id: 'm-text',
            type: 'frame',
            position: 'absolute',
            left: 10,
            top: 50,
            width: 80,
            height: 20,
            zIndex: 0,
            children: {
              type: 'text-frame',
              id: 'm-tf',
              content: '마스터 텍스트는 일반 도형에 밀리지 않아야 합니다',
              column: [80],
              gap: [],
              paragraphStyle: {},
              textStyle: {},
            },
          },
        ]),
      ],
    };

    const doc: DocumentData = {
      width: 210,
      height: 297,
      columns: 2,
      gap: 5,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      masters: [master],
      pages: [
        makePage('p1', [
          {
            id: 'normal-frame',
            type: 'frame',
            position: 'absolute',
            left: 10,
            top: 50,
            width: 40,
            height: 20,
            zIndex: 5,
            backgroundColor: '#00ff00',
          },
          {
            id: 'normal-text-frame',
            type: 'frame',
            position: 'absolute',
            left: 10,
            top: 10,
            width: 80,
            height: 20,
            zIndex: 1,
            children: {
              type: 'text-frame',
              id: 'n-tf',
              content: '일반 텍스트는 마스터 도형을 회피합니다',
              column: [80],
              gap: [],
              paragraphStyle: {},
              textStyle: {},
            },
          },
        ], { masterId: 'm1' }),
      ],
    };

    const engine = await buildDocEngine(doc);
    const pageEngine = engine.pageEngines[0]!;

    // OverlayCandidates / 단방향 회피 검증
    const masterTextFrame = pageEngine.childFrameEngines.find((f) => f.data.masterOriginId === 'm-text')!;
    const normalTextFrame = pageEngine.childFrameEngines.find((f) => f.data.id === 'normal-text-frame')!;
    // 마스터 텍스트 프레임은 일반 페이지 프레임(normal-frame)을 회피하지 않는다
    expect(masterTextFrame.overlayElements.some((o) => o.data.id === 'normal-frame')).toBe(false);
    // 일반 페이지 텍스트 프레임은 마스터 도형(m-underlay / m-overlay)을 회피한다
    expect(normalTextFrame.overlayElements.some((o) => o.data.masterOriginId === 'm-underlay')).toBe(true);
    expect(normalTextFrame.overlayElements.some((o) => o.data.masterOriginId === 'm-overlay')).toBe(true);

    // printPostData 순서 검증: underlayMasters → normalFrames → overlayMasters
    const post = pageEngine.printPostData;
    const frames = post.filter((p) => p.data.type === 'frame');
    // m-underlay(#eeeeee) → normal-frame(#00ff00) → m-overlay(#ff0000) 순서
    const idxUnder = frames.findIndex((r) => 'backgroundColor' in r.data && r.data.backgroundColor === '#eeeeee');
    const idxNormal = frames.findIndex((r) => 'backgroundColor' in r.data && r.data.backgroundColor === '#00ff00');
    const idxOver = frames.findIndex((r) => 'backgroundColor' in r.data && r.data.backgroundColor === '#ff0000');
    expect(idxUnder).toBeGreaterThanOrEqual(0);
    expect(idxNormal).toBeGreaterThan(idxUnder);
    expect(idxOver).toBeGreaterThan(idxNormal);
  });

  it('5. 동적 변수 토큰 조판, extractData 플레이스홀더 정규화 및 RunMap 비병합 불변식', async () => {
    const master: MasterPageData = {
      id: 'm1',
      prefix: 'A',
      name: '쪽번호 마스터',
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
              content: [
                { content: '§', variable: 'sectionName' },
                ' - ',
                { content: '#', variable: 'pageNumber' },
                '/',
                { content: '##', variable: 'pageCount' },
              ],
              column: [190],
              gap: [],
              paragraphStyle: { textAlign: 'right' },
              textStyle: {},
            },
          },
        ]),
      ],
    };

    const pages: PageData[] = [
      makePage('p1', [
        {
          id: 'p1-local-folio',
          type: 'frame',
          position: 'absolute',
          left: 10,
          top: 20,
          width: 100,
          height: 15,
          children: {
            type: 'text-frame',
            id: 'p1-tf',
            content: ['Page ', { content: '#', variable: 'pageNumber' }],
            column: [100],
            gap: [],
            paragraphStyle: {},
            textStyle: {},
          },
        },
      ], { masterId: 'm1', sectionName: '제1장' }),
      makePage('p2', [], { masterId: 'm1' }),
      makePage('p3', [], { masterId: 'm1', sectionName: '제2장' }),
    ];

    expect(resolvePageEffectiveSections(pages.map((p) => ({ id: p.id!, sectionName: p.sectionName })))).toEqual([
      '제1장',
      '제1장',
      '제2장',
    ]);

    const doc: DocumentData = {
      width: 210,
      height: 297,
      columns: 2,
      gap: 5,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      masters: [master],
      pages,
    };

    const engine = await buildDocEngine(doc);
    const extractPostText = (pe: PageEngine): string =>
      pe.printPostData
        .filter((d) => d.data.type === 'text-frame' && Array.isArray(d.chars))
        .flatMap((d) => d.chars!.map((c) => c.char))
        .join('');

    const p1Text = extractPostText(engine.pageEngines[0]!);
    const p2Text = extractPostText(engine.pageEngines[1]!);
    const p3Text = extractPostText(engine.pageEngines[2]!);

    expect(p1Text).toContain('제1장 - 1/3');
    expect(p2Text).toContain('제1장 - 2/3');
    expect(p3Text).toContain('제2장 - 3/3');

    // extractData 호출 시 투영된 마스터 프레임은 제외되고, 일반 프레임의 변수 토큰은 플레이스홀더 '#'로 정규화된다
    const extracted = engine.extractData;
    expect(extracted.pages![0]!.children!.length).toBe(1);
    const localTf = extracted.pages![0]!.children![0]!.children as { content: unknown[] };
    expect(localTf.content[1]).toEqual({ content: '#', variable: 'pageNumber' });

    // RunMap 비병합 불변식
    const sample = ['Page ', { content: '12', variable: 'pageNumber' as const }, ' end'];
    const { text, runMap } = inlineToPlain(sample);
    expect(text).toBe('Page 12 end');
    expect(runMap.length).toBe(3);
    expect(runMap[1]!.variable).toBe('pageNumber');
    expect(mergeAdjacentSameStyle(runMap).length).toBe(3);
    const reserialized = plainToInline(text, runMapFromContent(sample));
    expect(reserialized).toEqual(sample);
  });

  it('6. Wave 2: allowMasterOverride, primaryFlow 슬롯 유일성, detachedMasterFrameIds 투영 억제 및 omit-when-* 정규화', async () => {
    const master: MasterPageData = {
      id: 'master-w2',
      prefix: 'W',
      name: 'Wave2 Master',
      pages: [
        {
          id: 'mw2-slot-0',
          width: 210,
          height: 297,
          columns: 2,
          gap: 5,
          paddingTop: 10,
          paddingRight: 10,
          paddingBottom: 10,
          paddingLeft: 10,
          paragraphStyle: { lineGap: 1.2 },
          textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
          children: [
            {
              id: 'm-locked-folio',
              type: 'frame',
              left: 0,
              top: 0,
              width: 1,
              height: 2,
              allowMasterOverride: false, // primaryFlow: 'text'와 상충 → allowMasterOverride 소거됨
              primaryFlow: 'text',
            },
            {
              id: 'm-dup-primary',
              type: 'frame',
              left: 1,
              top: 0,
              width: 1,
              height: 2,
              allowMasterOverride: false,
              primaryFlow: 'text', // 같은 슬롯 내 중복 primaryFlow → 제거됨
            },
            {
              id: 'm-detached-target',
              type: 'frame',
              left: 0,
              top: 3,
              width: 2,
              height: 3,
            },
          ],
        },
      ],
    };

    const doc: DocumentData = {
      width: 210,
      height: 297,
      columns: 2,
      gap: 5,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      masters: [master],
      pages: [
        {
          id: 'p1',
          width: 210,
          height: 297,
          columns: 2,
          gap: 5,
          paddingTop: 10,
          paddingRight: 10,
          paddingBottom: 10,
          paddingLeft: 10,
          paragraphStyle: { lineGap: 1.2 },
          textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
          masterId: 'master-w2',
          detachedMasterFrameIds: ['m-detached-target', 'm-detached-target'],
          children: [],
        },
      ],
    };

    const normalized = normalizeDocumentData(doc);
    const normChildren = normalized.masters![0]!.pages[0]!.children!;
    expect('allowMasterOverride' in normChildren[0]!).toBe(false);
    expect(normChildren[0]!.primaryFlow).toBe('text');
    expect(normChildren[1]!.allowMasterOverride).toBe(false);
    expect('primaryFlow' in normChildren[1]!).toBe(false);
    expect(normalized.pages![0]!.detachedMasterFrameIds).toEqual(['m-detached-target']);

    const engine = await buildDocEngine(normalized);
    const projectedOrigins = engine.pageEngines[0]!.masterProjectedEngines.map((pe) => ({
      originId: pe.data.masterOriginId,
      allowMasterOverride: pe.allowMasterOverride,
      primaryFlow: pe.primaryFlow,
    }));
    expect(projectedOrigins).toEqual([
      { originId: 'm-locked-folio', allowMasterOverride: true, primaryFlow: 'text' },
      { originId: 'm-dup-primary', allowMasterOverride: false, primaryFlow: undefined },
    ]);

    // collectEffectiveMasterFramesForSlot은 detached/overridden 억제 이전의 유효 슬롯 원본 목록을 반환한다 (SSOT)
    const effectiveSlotFrames = collectEffectiveMasterFramesForSlot(normalized.masters!, 'master-w2', 0);
    expect(effectiveSlotFrames.map((f) => f.id)).toEqual([
      'm-locked-folio',
      'm-dup-primary',
      'm-detached-target',
    ]);
  });

  it('buildMasterEditViewData는 문서 pageStart·spreadPages와 무관하게 왼쪽부터(pageStart: left) 마스터 슬롯을 배치하고 mergeMasterCanvasData는 원본을 보존한다', async () => {
    const { buildMasterEditViewData, mergeMasterCanvasData } = await import('../master-ops');
    const doc: DocumentData = {
      width: 210,
      height: 297,
      paddingTop: 10,
      paddingRight: 10,
      paddingBottom: 10,
      paddingLeft: 10,
      columns: 1,
      gap: 0,
      spreadPages: 2,
      pageStart: 'right',
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      masters: [
        {
          id: 'master-2p',
          prefix: 'A',
          name: '양면',
          pages: [
            { id: 'slot-l', width: 210, height: 297, paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10, columns: 1, gap: 0, paragraphStyle: {}, textStyle: {}, children: [] },
            { id: 'slot-r', width: 210, height: 297, paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10, columns: 1, gap: 0, paragraphStyle: {}, textStyle: {}, children: [] },
          ],
        },
      ],
      pages: [
        { id: 'p1', width: 210, height: 297, paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10, columns: 1, gap: 0, paragraphStyle: {}, textStyle: {}, children: [] },
      ],
    };

    const view = buildMasterEditViewData(doc, 'master-2p');
    expect(view).not.toBeNull();
    expect(view!.pageStart).toBe('left');
    expect(view!.spreadPages).toBe(2);
    expect(view!.pages?.map((p) => p.id)).toEqual(['slot-l', 'slot-r']);

    const pagesView = buildMasterEditViewData({ ...doc, outputMode: 'pages' }, 'master-2p');
    expect(pagesView!.outputMode).toBe('pages');
    const spreadsView = buildMasterEditViewData({ ...doc, outputMode: 'spreads' }, 'master-2p');
    expect(spreadsView!.outputMode).toBe('spreads');

    const merged = mergeMasterCanvasData(doc, 'master-2p', view!);
    expect(merged.pageStart).toBe('right');
    expect(merged.spreadPages).toBe(2);
    expect(merged.pages?.map((p) => p.id)).toEqual(['p1']);
  });

  it('3면·4면 다면 마스터 생성·확장·축소 및 슬롯 매칭을 지원한다', async () => {
    const { createMasterPage, updateMasterPage, buildMasterEditViewData } = await import('../master-ops');
    const { pickMasterSlotPage } = await import('../master-resolver');
    const baseDoc: DocumentData = {
      width: 210,
      height: 297,
      paddingTop: 10,
      paddingRight: 10,
      paddingBottom: 10,
      paddingLeft: 10,
      columns: 1,
      gap: 0,
      spreadPages: 3,
      pageStart: 'left',
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      pages: [],
    };

    const created = createMasterPage(baseDoc, {
      prefix: 'T',
      name: '3단 접지',
      pageCount: 3,
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
    });
    const m3 = created.doc.masters![0]!;
    expect(m3.pages).toHaveLength(3);
    expect(pickMasterSlotPage(m3, 0)).toBe(m3.pages[0]);
    expect(pickMasterSlotPage(m3, 1)).toBe(m3.pages[1]);
    expect(pickMasterSlotPage(m3, 2)).toBe(m3.pages[2]);

    const view3 = buildMasterEditViewData(created.doc, m3.id);
    expect(view3!.spreadPages).toBe(3);

    const expanded = updateMasterPage(created.doc, m3.id, { pageCount: 4 });
    expect(expanded.masters![0]!.pages).toHaveLength(4);

    const shrunk = updateMasterPage(expanded, m3.id, { pageCount: 2 });
    expect(shrunk.masters![0]!.pages).toHaveLength(2);
  });
});
