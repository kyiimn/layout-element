import { describe, expect, it } from 'vitest';
import type { FrameData, PageData } from '@/types';
import { ColorRegistryEngineImpl } from './color-registry-engine';
import { FontLoaderEngineImpl } from './font-loader-engine';
import { PageEngine } from './page-engine';

/**
 * 테스트 페이지를 만든다.
 *
 * @param children - 프레임 배열
 * @returns PageData
 * @throws 없음
 */
const pageOf = (children: readonly FrameData[]): PageData => ({
  id: 'p1',
  pageNumber: 1,
  width: 100,
  height: 200,
  columns: 4,
  gap: 2,
  paragraphStyle: {},
  textStyle: {},
  children: [...children],
});

/**
 * 잠금 플래그를 가진 프레임 데이터를 만든다.
 *
 * @param id - 프레임 id
 * @param lock - lock 값 (생략 시 키 미방출)
 * @returns FrameData
 * @throws 없음
 */
const frameOf = (id: string, lock?: boolean): FrameData => ({
  type: 'frame',
  id,
  left: 0,
  top: 0,
  width: 1,
  height: 1,
  ...(lock === undefined ? {} : { lock }),
});

/**
 * 페이지 엔진을 만들어 프레임 트리를 커밋한다.
 *
 * @param children - 페이지 children
 * @returns layout 완료된 PageEngine
 * @throws 없음
 */
const makePageEngine = (children: readonly FrameData[]): PageEngine => {
  const engine = PageEngine.create(
    pageOf(children),
    FontLoaderEngineImpl.create(),
    ColorRegistryEngineImpl.create(),
  );
  engine.layout([...children]);
  return engine;
};

describe('FrameEngine.extractData — lock omit-when-false', () => {
  it('잠금 해제 프레임은 lock 키를 방출하지 않는다', () => {
    const page = makePageEngine([frameOf('a')]);
    const child = page.extractData.children?.[0];
    expect(child?.id).toBe('a');
    expect(child).not.toHaveProperty('lock');
    expect(JSON.stringify(page.extractData)).not.toContain('"lock"');
  });

  it('명시적 lock:false 입력도 키를 방출하지 않는다', () => {
    const page = makePageEngine([frameOf('a', false)]);
    expect(page.extractData.children?.[0]).not.toHaveProperty('lock');
  });

  it('잠금 프레임은 lock:true를 방출하고 왕복한다', () => {
    const page = makePageEngine([frameOf('a', true)]);
    const child = page.extractData.children?.[0];
    expect(child?.lock).toBe(true);

    const roundTrip = makePageEngine([child as FrameData]);
    expect(roundTrip.extractData.children?.[0]?.lock).toBe(true);
  });

  it('재주입에서 잠금을 해제하면 키가 다시 사라진다', () => {
    const locked = makePageEngine([frameOf('a', true)]);
    const lockedChild = locked.extractData.children?.[0] as FrameData;
    expect(lockedChild.lock).toBe(true);

    const unlocked = makePageEngine([{ ...lockedChild, lock: false }]);
    expect(unlocked.extractData.children?.[0]).not.toHaveProperty('lock');
  });

  it('syncDeclaredTextGeometry는 FrameEngine 재빌드 없이 extractData column/gap을 갱신한다', async () => {
    const fontLoader = FontLoaderEngineImpl.create();
    await fontLoader.init([]);
    const frame: FrameData = {
      type: 'frame',
      id: 'f-col',
      position: 'absolute',
      left: 10,
      top: 10,
      width: 40,
      height: 20,
      children: { type: 'text-frame', id: 'tf-col', content: '본문' },
    };
    const page = PageEngine.create(pageOf([frame]), fontLoader, ColorRegistryEngineImpl.create());
    page.layout([frame]);

    const fe = page.findEngineById('f-col') as import('./frame-engine').FrameEngine;
    expect(fe).toBeTruthy();
    fe.syncDeclaredTextGeometry(2, 4);

    const extracted = page.extractData.children?.[0]?.children;
    expect(Array.isArray(extracted)).toBe(false);
    if (extracted && !Array.isArray(extracted) && extracted.type === 'text-frame') {
      expect(extracted.column).toBe(2);
      expect(extracted.gap).toBe(4);
    }
  });
});
