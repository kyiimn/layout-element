import { describe, expect, it } from 'vitest';
import type {
  DataMergeOptions,
  DataRecord,
  PageVariableContext,
  TextInlineData,
  TextVariableKind,
} from '@/types';
import { hasAtomicTokenFields } from '@/types';
import { plainToInline, runMapFromContent } from '@/edit/run-map';

describe('data-merge.type', () => {
  it('DataRecord, DataMergeOptions, PageVariableContext, TextVariableKind 타입이 컴파일된다', () => {
    const record: DataRecord = { Name: 'Kim', City: 'Seoul' };
    const options: DataMergeOptions = { recordsPerPage: 'single', removeBlankLines: true };
    const kind: TextVariableKind = 'dataField';
    const ctx: PageVariableContext = {
      pageNumber: '1',
      pageCount: '1',
      sectionName: '',
      dataRecord: record,
    };

    expect(kind).toBe('dataField');
    expect(options.recordsPerPage).toBe('single');
    expect(ctx.dataRecord?.Name).toBe('Kim');
  });

  it('dataFieldName은 omit-when-undefined로 직렬화되고 run-map 라운드트립에서 보존된다', () => {
    const regularRun: TextInlineData = { content: 'plain' };
    expect('dataFieldName' in regularRun).toBe(false);
    expect(hasAtomicTokenFields(regularRun)).toBe(false);

    const fieldRun: TextInlineData = {
      content: '«Email»',
      variable: 'dataField',
      dataFieldName: 'Email',
      characterStyleName: 'Emph',
    };
    expect(hasAtomicTokenFields(fieldRun)).toBe(true);

    const runMap = runMapFromContent(['To: ', fieldRun]);
    const roundtripped = plainToInline('To: «Email»', runMap);
    const restored = roundtripped.find((x) => typeof x !== 'string') as TextInlineData;
    expect(restored.variable).toBe('dataField');
    expect(restored.dataFieldName).toBe('Email');
    expect(restored.characterStyleName).toBe('Emph');
  });
});
