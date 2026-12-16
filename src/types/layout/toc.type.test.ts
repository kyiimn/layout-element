import { describe, expect, it } from 'vitest';
import { TOC_SEPARATOR_PRESETS } from '@/constants';
import {
  isTocPdfInteractive,
  resolveTocEntryStyle,
  resolveTocNumberedParagraphs,
} from '@/types';
import type { TocInstanceData, TocStyleDefinition } from '@/types';

describe('toc.type 해석 함수', () => {
  it('resolveTocEntryStyle: 레거시 entryStyleName → named, 신형 entryStyle 우선, 미지정 → undefined', () => {
    expect(resolveTocEntryStyle({ entryStyleName: 'A' })).toEqual({ type: 'named', styleName: 'A' });
    expect(
      resolveTocEntryStyle({ entryStyle: { type: 'sameAsSource' }, entryStyleName: 'A' }),
    ).toEqual({ type: 'sameAsSource' });
    expect(resolveTocEntryStyle({})).toBeUndefined();
  });

  it('resolveTocNumberedParagraphs: 기본 includeFullParagraph, 레거시 false → excludeNumbers, 신형 우선', () => {
    expect(resolveTocNumberedParagraphs({})).toBe('includeFullParagraph');
    expect(resolveTocNumberedParagraphs({ includeListNumbering: false })).toBe('excludeNumbers');
    expect(
      resolveTocNumberedParagraphs({ numberedParagraphs: 'includeNumbersOnly', includeListNumbering: false }),
    ).toBe('includeNumbersOnly');
  });

  it('isTocPdfInteractive: 레거시 폴백과 스냅샷 게이트', () => {
    const style = (over: Partial<TocStyleDefinition> = {}): TocStyleDefinition => ({
      id: 's1',
      name: 'TOC',
      title: '목차',
      entries: [],
      ...over,
    });
    const instance = (over: Partial<TocInstanceData> = {}): TocInstanceData => ({
      id: 'i1',
      tocStyleId: 's1',
      storyId: 'st1',
      sourceHash: 'h',
      ...over,
    });

    // 스냅샷 없음 + 스타일 createPdfBookmarks 미지정 → false
    expect(isTocPdfInteractive({ tocStyles: [style()] }, instance())).toBe(false);
    // 스냅샷 없음 + createPdfBookmarks: true → true (레거시 폴백)
    expect(isTocPdfInteractive({ tocStyles: [style({ createPdfBookmarks: true })] }, instance())).toBe(true);
    // 스냅샷 + bookmarks 미지정 → true (기본 true)
    expect(
      isTocPdfInteractive(
        { tocStyles: [style()] },
        instance({ generatedEntries: [{ text: 't', level: 1, pageIndex: 0, textRange: { start: 0, end: 1 } }] }),
      ),
    ).toBe(true);
    // 스냅샷 + bookmarks: false → false
    expect(
      isTocPdfInteractive(
        { tocStyles: [style()] },
        instance({
          generatedEntries: [{ text: 't', level: 1, pageIndex: 0, textRange: { start: 0, end: 1 } }],
          bookmarks: false,
        }),
      ),
    ).toBe(false);
    // 스냅샷 + 스타일 삭제 → true (스냅샷 유지)
    expect(
      isTocPdfInteractive(
        { tocStyles: [] },
        instance({ generatedEntries: [{ text: 't', level: 1, pageIndex: 0, textRange: { start: 0, end: 1 } }] }),
      ),
    ).toBe(true);
    // 빈 스냅샷 배열(0항목)도 스냅샷 존재로 취급 → bookmarks(기본 true) 따름
    expect(isTocPdfInteractive({ tocStyles: [style()] }, instance({ generatedEntries: [] }))).toBe(true);
    expect(
      isTocPdfInteractive({ tocStyles: [style()] }, instance({ generatedEntries: [], bookmarks: false })),
    ).toBe(false);
    expect(isTocPdfInteractive({ tocStyles: [] }, instance({ generatedEntries: [] }))).toBe(true);
  });
});

describe('TOC_SEPARATOR_PRESETS', () => {
  it('5종 특수문자가 모두 서로 다르다', () => {
    expect(TOC_SEPARATOR_PRESETS).toHaveLength(5);
    const chars = TOC_SEPARATOR_PRESETS.map((p) => p.char);
    expect(new Set(chars).size).toBe(5);
    const codes = TOC_SEPARATOR_PRESETS.map((p) => p.inDesignCode);
    expect(new Set(codes).size).toBe(5);
  });
});
