import { describe, expect, it } from 'vitest';
import { type DocumentData, type PageData } from '@/types';
import { normalizeDocumentData } from './document-normalize';
import { DocumentEngine } from './document-engine';
import { PageEngine } from './page-engine';
import { FontLoaderEngineImpl } from './font-loader-engine';
import { ColorRegistryEngineImpl } from './color-registry-engine';
import { createMasterPage, duplicateMasterPage, updateMasterPage } from './master-ops';
import { createDocumentSkeleton } from './layout-document';
import type { TextFrameEngine } from './text-frame-engine';

const createResources = async () => {
  const font = FontLoaderEngineImpl.create();
  const color = ColorRegistryEngineImpl.create();
  await font.init([{ family: 'sans-serif', ttfFilename: '', base64Data: '' }]);
  color.init({
    black: { c: 0, m: 0, y: 0, k: 255 },
    red: { c: 0, m: 255, y: 255, k: 0 },
    blue: { c: 255, m: 255, y: 0, k: 0 },
  });
  return { font, color };
};

const basePage = (id: string, extra: Partial<PageData> = {}): PageData => ({
  id,
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: {},
  children: [],
  ...extra,
});

describe('DocumentData.styleName / PageData.styleName (Phase 0)', () => {
  it('빈 styleName은 normalizeDocumentData에서 키가 생략된다 (omit-when-undefined)', () => {
    const raw: DocumentData = {
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      styleName: '   ',
      pages: [basePage('p1', { styleName: '' })],
    };
    const normalized = normalizeDocumentData(raw);
    expect('styleName' in normalized).toBe(false);
    expect('styleName' in normalized.pages[0]!).toBe(false);
  });

  it('유효한 styleName은 trim되어 보존된다', () => {
    const raw: DocumentData = {
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      styleName: ' 본문 ',
      pages: [basePage('p1', { styleName: ' 제목 ' })],
    };
    const normalized = normalizeDocumentData(raw);
    expect(normalized.styleName).toBe('본문');
    expect(normalized.pages[0]!.styleName).toBe('제목');
  });

  it('PageEngine은 doc.styleName → doc직접값 → page.styleName → page직접값 순으로 병합한다', async () => {
    const { font, color } = await createResources();
    const docData: DocumentData = {
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      styleName: 'DocBase',
      textStyle: { color: 'red' },
      paragraphStyle: { textAlign: 'left' },
      styles: [
        {
          name: 'DocBase',
          textStyle: { fontFamily: 'sans-serif', fontSize: 4, color: 'black' },
          paragraphStyle: { lineGap: 1.5, textAlign: 'justify' },
        },
        {
          name: 'PageBase',
          textStyle: { fontSize: 6 },
          paragraphStyle: { lineGap: 2.0 },
        },
      ],
      pages: [
        basePage('p1', {
          styleName: 'PageBase',
          textStyle: { fontWeight: 700 },
          paragraphStyle: { spaceBefore: 3 },
        }),
      ],
    };

    const docEngine = DocumentEngine.create(docData, font, color);
    const pageEngine = PageEngine.create(docData.pages![0]!, font, color);
    docEngine.adoptPageEngines([pageEngine]);

    expect(pageEngine.effectiveTextStyle).toMatchObject({
      fontFamily: 'sans-serif',
      color: 'red',
      fontSize: 6,
      fontWeight: 700,
    });
    expect(pageEngine.effectiveParagraphStyle).toMatchObject({
      textAlign: 'left',
      lineGap: 2.0,
      spaceBefore: 3,
    });
  });

  it('createMasterPage와 updateMasterPage가 슬롯 styleName을 생성·수정·해제한다', () => {
    const baseDoc: DocumentData = {
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      pages: [basePage('p1')],
    };
    const created = createMasterPage(baseDoc, {
      prefix: 'A',
      name: '마스터',
      pageCount: 2,
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      styleName: '본문',
    });
    const createdMaster = created.doc.masters!.find((m) => m.id === created.createdMasterId)!;
    expect(createdMaster.pages[0]!.styleName).toBe('본문');
    expect(createdMaster.pages[1]!.styleName).toBe('본문');

    const updated = updateMasterPage(created.doc, created.createdMasterId, {
      styleName: '특집',
    });
    expect(updated.masters![0]!.pages[0]!.styleName).toBe('특집');

    const cleared = updateMasterPage(updated, created.createdMasterId, {
      styleName: null,
    });
    expect('styleName' in cleared.masters![0]!.pages[0]!).toBe(false);

    const duplicated = duplicateMasterPage(updated, created.createdMasterId)!;
    expect(duplicated).not.toBeNull();
    const dupMaster = duplicated.doc.masters!.find((m) => m.id === duplicated.duplicatedMasterId)!;
    expect(dupMaster.pages[0]!.styleName).toBe('특집');
    expect(dupMaster.pages[1]!.styleName).toBe('특집');
  });

  it('TextFrameData 병합 및 styles 변경 시 하위 TextFrameEngine 줄바꿈을 재계산한다', async () => {
    const { font, color } = await createResources();
    const longText = '가나다라마바사아자차카타파하 '.repeat(2);
    const docData: DocumentData = {
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      styleName: 'DocBase',
      styles: [
        {
          name: 'DocBase',
          textStyle: { fontFamily: 'sans-serif', fontSize: 2, color: 'black' },
          paragraphStyle: { lineGap: 1.4, textAlign: 'left' },
        },
        {
          name: 'PageBase',
          textStyle: { fontSize: 2 },
          paragraphStyle: { textAlign: 'center' },
        },
      ],
      pages: [
        basePage('p1', {
          styleName: 'PageBase',
          textStyle: { color: 'blue' },
          children: [
            {
              id: 'f1',
              type: 'frame',
              position: 'absolute',
              left: 10,
              top: 10,
              width: 30,
              height: 200,
              children: {
                id: 'tf1',
                type: 'text-frame',
                content: longText,
                textStyle: { fontWeight: 700 },
                paragraphStyle: { textAlign: 'right' },
              },
            },
          ],
        }),
      ],
    };

    const docEngine = DocumentEngine.create(docData, font, color);
    const pageData = docData.pages![0]!;
    const pageEngine = PageEngine.create(pageData, font, color);
    docEngine.adoptPageEngines([pageEngine]);
    pageEngine.layout(pageData.children ?? []);

    const tfEngine = pageEngine.findEngineById('tf1') as TextFrameEngine;
    expect(tfEngine.effectiveTextStyle).toMatchObject({
      fontFamily: 'sans-serif',
      fontSize: 2,
      color: 'blue',
      fontWeight: 700,
    });
    expect(tfEngine.effectiveParagraphStyle).toMatchObject({
      lineGap: 1.4,
      textAlign: 'right',
    });
    const initialLineCount = tfEngine.columnContents[0]!.length;
    expect(initialLineCount).toBeGreaterThan(0);

    // styles 정의의 fontSize를 크게 변경해 재주입하면 줄바꿈이 재계산된다
    const nextDocData: DocumentData = {
      ...docData,
      styles: [
        docData.styles![0]!,
        {
          name: 'PageBase',
          textStyle: { fontSize: 4 },
          paragraphStyle: { textAlign: 'center' },
        },
      ],
    };
    const nextDocEngine = DocumentEngine.create(nextDocData, font, color);
    nextDocEngine.adoptPageEngines([pageEngine]);
    pageEngine.layout();

    expect(tfEngine.effectiveTextStyle.fontSize).toBe(4);
    expect(tfEngine.columnContents[0]!.length).toBeGreaterThan(initialLineCount);
  });

  it('createDocumentSkeleton이 PageStructData.styleName을 문서·페이지 스켈레톤에 복사하고 빈 값은 생략한다', () => {
    const withStyle = createDocumentSkeleton({
      width: 350,
      height: 540,
      columns: [350],
      gap: 0,
      styleName: ' 본문 ',
    });
    expect(withStyle.styleName).toBe('본문');
    expect(withStyle.pages?.[0]?.styleName).toBe('본문');

    const withoutStyle = createDocumentSkeleton({
      width: 350,
      height: 540,
      columns: [350],
      gap: 0,
      styleName: '  ',
    });
    expect('styleName' in withoutStyle).toBe(false);
    expect('styleName' in (withoutStyle.pages?.[0] ?? {})).toBe(false);
  });
});
