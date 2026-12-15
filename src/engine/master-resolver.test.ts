import { describe, expect, it } from 'vitest';
import type { PageVariableContext, TextInlineData } from '@/types';
import { INLINE_MARKER_SENTINEL } from '@/constants';
import { insertTextIntoInline } from '@/edit/run-map';
import {
  canonicalizeVariablePlaceholder,
  canonicalizeVariableRuns,
  resolveContentVariables,
  resolveVariableContextValue,
  resolveVariableTokenDisplay,
} from './master-resolver';

describe('master-resolver — dataField & 기존 변수 치환', () => {
  it('dataField 런을 ctx.dataRecord 값으로 치환한다', () => {
    const content: (string | TextInlineData)[] = [
      '성명: ',
      { content: '«Name»', variable: 'dataField', dataFieldName: 'Name' },
    ];
    const ctx: PageVariableContext = {
      pageNumber: '1',
      pageCount: '3',
      sectionName: 'Intro',
      dataRecord: { Name: '홍길동' },
    };

    const resolved = resolveContentVariables(content, ctx) as (string | TextInlineData)[];
    expect((resolved[1] as TextInlineData).content).toBe('홍길동');
  });

  it('ctx.dataRecord가 없으면 dataField 자리표시자를 유지한다', () => {
    const content: (string | TextInlineData)[] = [
      { content: '«Name»', variable: 'dataField', dataFieldName: 'Name' },
    ];
    const ctx: PageVariableContext = {
      pageNumber: '1',
      pageCount: '1',
      sectionName: '',
    };

    const resolved = resolveContentVariables(content, ctx) as (string | TextInlineData)[];
    expect((resolved[0] as TextInlineData).content).toBe('«Name»');
  });

  it('레코드에 필드가 없거나 빈 문자열이면 보이지 않는 0폭 센티넬로 치환한다', () => {
    const content: (string | TextInlineData)[] = [
      { content: '«Missing»', variable: 'dataField', dataFieldName: 'Missing' },
      { content: '«Empty»', variable: 'dataField', dataFieldName: 'Empty' },
      { content: '§', variable: 'sectionName' },
    ];
    const ctx: PageVariableContext = {
      pageNumber: '1',
      pageCount: '1',
      sectionName: '',
      dataRecord: { Empty: '' },
    };

    const resolved = resolveContentVariables(content, ctx) as (string | TextInlineData)[];
    expect((resolved[0] as TextInlineData).content).toBe(INLINE_MARKER_SENTINEL);
    expect((resolved[1] as TextInlineData).content).toBe(INLINE_MARKER_SENTINEL);
    expect((resolved[2] as TextInlineData).content).toBe(INLINE_MARKER_SENTINEL);
    expect(resolved[0]).toMatchObject({ variable: 'dataField', dataFieldName: 'Missing' });
  });

  it('빈 값 센티넬은 편집 파이프라인에서 일반 원자 토큰처럼 보존된다', () => {
    const content: (string | TextInlineData)[] = ['To: ', { content: '«Phone»', variable: 'dataField', dataFieldName: 'Phone' }, '!'];
    const resolved = resolveContentVariables(content, {
      pageNumber: '1',
      pageCount: '1',
      sectionName: '',
      dataRecord: { Phone: '' },
    }) as (string | TextInlineData)[];

    const typed = insertTextIntoInline(resolved, 0, 'X');

    expect(typed[1]).toMatchObject({ content: INLINE_MARKER_SENTINEL, variable: 'dataField', dataFieldName: 'Phone' });
    expect(typed).toHaveLength(3);
  });

  it('변수 토큰 원본은 어떤 값이 기록돼도 정규 플레이스홀더로 정규화된다', () => {
    const content: (string | TextInlineData)[] = [
      'To: ',
      { content: 'Acme', variable: 'dataField', dataFieldName: 'Company', textInlineStyle: { fontWeight: 700 } },
      { content: '7', variable: 'pageNumber' },
      'plain',
    ];

    const canonical = canonicalizeVariableRuns(content) as (string | TextInlineData)[];

    expect(canonical[1]).toEqual({ content: '«Company»', variable: 'dataField', dataFieldName: 'Company', textInlineStyle: { fontWeight: 700 } });
    expect(canonical[2]).toEqual({ content: '#', variable: 'pageNumber' });
    expect(canonical[0]).toBe('To: ');
    expect(canonical[3]).toBe('plain');
    const untouched: (string | TextInlineData)[] = ['a', { content: 'b', textInlineStyle: { fontWeight: 700 } }];
    expect(canonicalizeVariableRuns(untouched)).toBe(untouched);
  });

  it('삽입 경로 표시 문자열은 화면 치환과 같은 규칙을 따른다', () => {
    const token = { content: '«Name»', variable: 'dataField', dataFieldName: 'Name' } as const;

    expect(resolveVariableTokenDisplay(token, undefined)).toBe('«Name»');
    expect(resolveVariableTokenDisplay(token, { pageNumber: '1', pageCount: '1', sectionName: '', dataRecord: { Name: '홍길동' } })).toBe('홍길동');
    expect(resolveVariableTokenDisplay(token, { pageNumber: '1', pageCount: '1', sectionName: '', dataRecord: { Name: '' } })).toBe(INLINE_MARKER_SENTINEL);
  });

  it('pageNumber, pageCount, sectionName 기존 변수 치환 회귀 없음', () => {
    const content: (string | TextInlineData)[] = [
      { content: '#', variable: 'pageNumber' },
      '/',
      { content: '##', variable: 'pageCount' },
      ' ',
      { content: '§', variable: 'sectionName' },
    ];
    const ctx: PageVariableContext = {
      pageNumber: '2',
      pageCount: '10',
      sectionName: 'Chapter 1',
    };

    const resolved = resolveContentVariables(content, ctx) as (string | TextInlineData)[];
    expect((resolved[0] as TextInlineData).content).toBe('2');
    expect((resolved[2] as TextInlineData).content).toBe('10');
    expect((resolved[4] as TextInlineData).content).toBe('Chapter 1');

    expect(resolveVariableContextValue(ctx, 'pageNumber')).toBe('2');
    expect(resolveVariableContextValue(ctx, 'dataField')).toBeUndefined();
    expect(canonicalizeVariablePlaceholder('dataField', 'Name')).toBe('«Name»');
  });
});
