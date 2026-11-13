import { describe, expect, it } from 'vitest';
import type { DocumentData, FrameData, PageData } from '@/types';
import { buildCrossPageTransitionDocument } from './cross-page-transition';

/**
 * 테스트 페이지를 만든다.
 *
 * @param id - 페이지 id
 * @param children - 프레임 배열
 * @returns PageData
 * @throws 없음
 */
const pageOf = (id: string, children: readonly FrameData[]): PageData => ({
  id,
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
 * 페이지 배열로 테스트 문서를 만든다.
 *
 * @param pages - 페이지 배열
 * @returns DocumentData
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
});

/**
 * 단일 대상 프레임을 전환하고 결과 프레임을 반환한다.
 *
 * @param frame - 대상 프레임
 * @param partial - 걸침 전환 입력
 * @param positionChanged - position 변경 여부
 * @returns 전환 결과와 결과 프레임
 * @throws 없음
 */
const transition = (
  frame: FrameData,
  partial: Parameters<typeof buildCrossPageTransitionDocument>[2],
  positionChanged: boolean,
): { built: NonNullable<ReturnType<typeof buildCrossPageTransitionDocument>>; frame: FrameData } => {
  const built = buildCrossPageTransitionDocument(docOf([pageOf('p1', [frame])]), [frame.id!], partial, positionChanged)!;
  const resultDoc = built.document;
  return { built, frame: resultDoc.pages![0]!.children![0] as FrameData };
};

describe('buildCrossPageTransitionDocument', () => {
  it('걸침 생성: static 전폭 width와 기본 destWidth를 채운다', () => {
    const { built, frame } = transition(
      { type: 'frame', id: 'a', left: 0, top: 0, width: 1, height: 1, zIndex: 3 },
      { crossPageCount: 1 },
      false,
    );

    expect(built.changed).toBe(true);
    expect(built.expandedIds).toEqual(['a']);
    expect(frame.crossPage).toEqual({ direction: 'next', destCount: 1, destWidth: 1 });
    expect(frame.width).toBe(4);
  });

  it('걸침 확장: 기존 destWidth를 보존한다', () => {
    const { built, frame } = transition(
      { type: 'frame', id: 'a', left: 0, top: 0, width: 4, height: 1, crossPage: { direction: 'next', destCount: 1, destWidth: 2 } },
      { crossPageCount: 2 },
      false,
    );

    expect(built.changed).toBe(true);
    expect(built.expandedIds).toEqual(['a']);
    expect(frame.crossPage).toEqual({ direction: 'next', destCount: 2, destWidth: 2 });
  });

  it('걸침 해제: descriptor를 소거한다', () => {
    const { built, frame } = transition(
      { type: 'frame', id: 'a', left: 0, top: 0, width: 4, height: 1, crossPage: { direction: 'next', destCount: 1, destWidth: 2 } },
      { crossPageCount: 0 },
      false,
    );

    expect(built.changed).toBe(true);
    expect(built.collapsedIds).toEqual(['a']);
    expect(frame.crossPage).toBeUndefined();
  });

  it('absolute 전환: destWidthMm을 사용한다', () => {
    const { built, frame } = transition(
      { type: 'frame', id: 'a', left: 10, top: 0, width: 80, height: 10, position: 'absolute' },
      { crossPageCount: 1, crossPageDestWidthMm: 60 },
      false,
    );

    expect(built.changed).toBe(true);
    expect(frame.crossPage).toEqual({ direction: 'next', destCount: 1, destWidthMm: 60 });
  });

  it('positionChanged 시 기존 destWidth를 partial보다 우선한다', () => {
    const { built, frame } = transition(
      { type: 'frame', id: 'a', left: 0, top: 0, width: 4, height: 1, crossPage: { direction: 'next', destCount: 1, destWidth: 3 } },
      { crossPageCount: 2, crossPageDestWidth: 2 },
      true,
    );

    expect(built.changed).toBe(true);
    expect(frame.crossPage).toEqual({ direction: 'next', destCount: 2, destWidth: 3 });
  });

  it('변경 없으면 changed=false를 반환한다', () => {
    const { built } = transition(
      { type: 'frame', id: 'a', left: 0, top: 0, width: 4, height: 1, crossPage: { direction: 'next', destCount: 1, destWidth: 2 } },
      { crossPageCount: 1 },
      false,
    );

    expect(built.changed).toBe(false);
  });
});
