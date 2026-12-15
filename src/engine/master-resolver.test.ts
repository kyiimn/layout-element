import { describe, expect, it } from 'vitest';
import type { PageVariableContext, TextInlineData } from '@/types';
import {
  canonicalizeVariablePlaceholder,
  resolveContentVariables,
  resolveVariableContextValue,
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

  it('레코드에 필드가 없거나 빈 문자열이면 빈 문자열로 치환한다', () => {
    const content: (string | TextInlineData)[] = [
      { content: '«Missing»', variable: 'dataField', dataFieldName: 'Missing' },
      { content: '«Empty»', variable: 'dataField', dataFieldName: 'Empty' },
    ];
    const ctx: PageVariableContext = {
      pageNumber: '1',
      pageCount: '1',
      sectionName: '',
      dataRecord: { Empty: '' },
    };

    const resolved = resolveContentVariables(content, ctx) as (string | TextInlineData)[];
    expect((resolved[0] as TextInlineData).content).toBe('');
    expect((resolved[1] as TextInlineData).content).toBe('');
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
