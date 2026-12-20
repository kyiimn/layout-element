import { describe, expect, it } from 'vitest';
import type { DocumentData, FrameData, PageData } from '@/types';
import { DocumentEngine } from './document-engine';
import { PageEngine } from './page-engine';
import { FontLoaderEngineImpl } from './font-loader-engine';
import { ColorRegistryEngineImpl } from './color-registry-engine';
import { buildZOrderDocument } from './z-order';
import { buildCrossPageTransitionDocument } from './cross-page-transition';

/**
 * 테스트 페이지를 만든다.
 *
 * @param id - 페이지 id
 * @param pageNumber - 페이지 번호
 * @param children - 프레임 배열
 * @returns PageData
 * @throws 없음
 */
const pageOf = (id: string, pageNumber: number, children: readonly FrameData[]): PageData => ({
  id,
  pageNumber,
  width: 100,
  height: 200,
  columns: 4,
  gap: 2,
  paragraphStyle: {},
  textStyle: {},
  children: [...children],
});

/**
 * 페이지 배열로 맞닿은 면 문서를 만든다.
 *
 * @param pages - 페이지 배열
 * @returns DocumentData (spreadPages=2, slotMode='positional')
 * @throws 없음
 */
const docOf = (pages: readonly PageData[]): DocumentData => ({
  pages: [...pages],
  width: 100,
  height: 200,
  columns: 4,
  gap: 2,
  paragraphStyle: {},
  textStyle: {},
  spreadPages: 2,
  slotMode: 'positional',
});

/**
 * 문서 데이터로 페이지 엔진을 다시 만들어 커밋하고 문서 레이아웃을 수행한다.
 *
 * @param engine - 대상 DocumentEngine
 * @param data - 커밋할 문서 데이터
 * @returns void
 * @throws 없음
 */
const commit = (engine: DocumentEngine, data: DocumentData): void => {
  const font = FontLoaderEngineImpl.create();
  const color = ColorRegistryEngineImpl.create();
  const pageEngines = (data.pages ?? []).map(page => {
    const pageEngine = PageEngine.create(page, font, color);
    pageEngine.layout(page.children ?? []);
    return pageEngine;
  });
  engine.data = data;
  engine.adoptPageEngines(pageEngines);
  engine.layout();
};

/**
 * 걸침 플래그가 켜진 DocumentEngine을 준비한다.
 *
 * @param data - 초기 문서 데이터
 * @returns layout 완료된 DocumentEngine
 * @throws 없음
 */
const makeEngine = (data: DocumentData): DocumentEngine => {
  const engine = DocumentEngine.create(data, FontLoaderEngineImpl.create(), ColorRegistryEngineImpl.create());
  engine.crossPageSpan = true;
  commit(engine, data);
  return engine;
};

describe('z-order 문서 커밋 — 걸침 파생 재계산', () => {
  it('z 변경 후 document layout이 crossPageInbound renderZIndex를 갱신한다', () => {
    const data = docOf([
      pageOf('p1', 1, [{
        type: 'frame',
        id: 'span',
        left: 0,
        top: 0,
        width: 2,
        height: 2,
        zIndex: 3,
        crossPage: { direction: 'next', destCount: 1, destWidth: 1 },
      }]),
      pageOf('p2', 2, [{ type: 'frame', id: 'd', left: 0, top: 0, width: 1, height: 1, zIndex: 50 }]),
    ]);
    const engine = makeEngine(data);
    expect(engine.pageEngines[1]?.crossPageInbound[0]?.zIndex).toBe(4);

    const built = buildZOrderDocument(engine.data, ['span'], 'bring-to-front');
    expect(built).not.toBeNull();
    commit(engine, built!.document);

    expect(engine.pageEngines[1]?.crossPageInbound[0]?.zIndex).toBe(52);
  });

  it('동률 z=0에서 bring-to-front 후 상대면 foreign overlay가 주입된다', () => {
    const data = docOf([
      pageOf('p1', 1, [{
        type: 'frame',
        id: 'span',
        left: 0,
        top: 0,
        width: 2,
        height: 2,
        zIndex: 0,
        crossPage: { direction: 'next', destCount: 1, destWidth: 1 },
      }]),
      pageOf('p2', 2, [{ type: 'frame', id: 'd', left: 0, top: 0, width: 1, height: 1, zIndex: 0 }]),
    ]);
    const engine = makeEngine(data);

    const built = buildZOrderDocument(engine.data, ['span'], 'bring-to-front');
    expect(built).not.toBeNull();
    commit(engine, built!.document);

    expect(engine.pageEngines[1]?.crossPageInbound[0]?.zIndex).toBe(2);
    const foreign = engine.pageEngines[1]?.foreignOverlays ?? [];
    expect(foreign.some(overlay => overlay.data.id === 'span')).toBe(true);
  });

  it('재정렬 후 crossPagePrintSnippets가 renderZ를 갱신한다', () => {
    const data = docOf([
      pageOf('p1', 1, [{
        type: 'frame',
        id: 'span',
        left: 0,
        top: 0,
        width: 2,
        height: 2,
        zIndex: 3,
        crossPage: { direction: 'next', destCount: 1, destWidth: 1 },
      }]),
      pageOf('p2', 2, [{ type: 'frame', id: 'd', left: 0, top: 0, width: 1, height: 1, zIndex: 50 }]),
    ]);
    const engine = makeEngine(data);

    const built = buildZOrderDocument(engine.data, ['span'], 'bring-to-front');
    expect(built).not.toBeNull();
    commit(engine, built!.document);

    const snippet = engine.crossPagePrintSnippets.find(item => item.frameId === 'span');
    expect(snippet?.zIndex).toBe(52);
  });
  it('걸침 생성(transition) + bring-to-front 조합이 동률 z에서도 상대면 위로 배치된다', () => {
    const data = docOf([
      pageOf('p1', 1, [{ type: 'frame', id: 'a', left: 0, top: 0, width: 2, height: 2, zIndex: 0 }]),
      pageOf('p2', 2, [{ type: 'frame', id: 'd', left: 0, top: 0, width: 1, height: 1, zIndex: 0 }]),
    ]);
    const engine = makeEngine(data);

    const transitioned = buildCrossPageTransitionDocument(engine.data, ['a'], { crossPageCount: 1 }, false);
    expect(transitioned?.changed).toBe(true);
    const zBuilt = buildZOrderDocument(transitioned!.document, ['a'], 'bring-to-front');
    expect(zBuilt).not.toBeNull();
    commit(engine, zBuilt!.document);

    expect(engine.pageEngines[1]?.crossPageInbound[0]?.zIndex).toBe(2);
    const foreign = engine.pageEngines[1]?.foreignOverlays ?? [];
    expect(foreign.some(overlay => overlay.data.id === 'a')).toBe(true);
  });
});
