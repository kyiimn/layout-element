import { describe, expect, it } from 'vitest';
import {
  type DocumentData,
  type MasterPageData,
  type PageData,
} from '@/types';
import { normalizeDocumentData } from '@/engine';
import { DocumentEngine } from '@/engine/document-engine';
import { PageEngine } from '@/engine/page-engine';
import { buildMasterEditViewData } from '@/engine/master-ops';
import { buildTextFrameDrawList } from '@/engine/paragraph-canvas';
import { FontLoaderEngineImpl } from '@/engine/font-loader-engine';
import { ColorRegistryEngineImpl } from '@/engine/color-registry-engine';
import {
  deleteTextFromInline,
  inlineToPlain,
  insertTextIntoInline,
  normalizeRunMap,
  plainToInline,
  runMapFromContent,
} from './run-map';
import { navigateArrowLeft, navigateArrowRight, type NavContext } from './text-navigation';
import type { TextEditCoordinateMapper } from './text-edit-coordinate-mapper';

const makePage = (id: string, extra: Partial<PageData> = {}): PageData => ({
  id,
  width: 210,
  height: 297,
  columns: 2,
  gap: 5,
  paragraphStyle: { lineGap: 1.2 },
  textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
  children: [],
  ...extra,
});

describe('Phase 3: Master Edit Interactions & Variable Context', () => {
  it('DocumentEngine._masterVariableContext가 설정되면 변수 토큰이 마스터 접두사 및 <섹션 이름>으로 치환되고 직렬화에서 제외된다', async () => {
    const font = FontLoaderEngineImpl.create();
    await font.init([{ family: 'sans-serif', ttfFilename: '', base64Data: '' }]);
    const color = ColorRegistryEngineImpl.create();
    color.init({});

    const master: MasterPageData = {
      id: 'm1',
      prefix: 'A',
      name: '마스터',
      pages: [
        makePage('ms1', {
          children: [
            {
              id: 'mf1',
              type: 'frame',
              position: 'absolute',
              left: 10,
              top: 10,
              width: 150,
              height: 20,
              children: {
                type: 'text-frame',
                id: 'mtf1',
                content: [
                  { content: '§', variable: 'sectionName' },
                  ' ',
                  { content: '#', variable: 'pageNumber' },
                  '/',
                  { content: '##', variable: 'pageCount' },
                ],
                column: [150],
                gap: [],
                paragraphStyle: {},
                textStyle: {},
              },
            },
          ],
        }),
      ],
    };

    const viewDoc: DocumentData = {
      width: 210,
      height: 297,
      columns: 2,
      gap: 5,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      pages: master.pages,
      _masterVariableContext: {
        pageNumber: master.prefix,
        pageCount: master.prefix,
        sectionName: '<섹션 이름>',
      },
    };

    const normalized = normalizeDocumentData(viewDoc);
    expect('_masterVariableContext' in normalized).toBe(false);

    const engine = DocumentEngine.create(viewDoc, font, color, 96 / 25.4);
    const pe = PageEngine.create(viewDoc.pages![0]!, font, color, 96 / 25.4);
    pe.layout(viewDoc.pages![0]!.children ?? []);
    engine.adoptPageEngines([pe]);
    engine.layout();

    const text = pe.printPostData
      .filter((d) => d.data.type === 'text-frame' && Array.isArray(d.chars))
      .flatMap((d) => d.chars!.map((c) => c.char))
      .join('');
    expect(text).toContain('<섹션 이름> A/A');
  });

  it('RunMap: 변수 토큰은 normalizeRunMap에서도 병합되지 않으며 원자 삭제 후 인접 텍스트가 유지된다', () => {
    const content = ['앞 ', { content: '12', variable: 'pageNumber' as const }, ' 뒤'];
    const { runMap } = inlineToPlain(content);
    const normalizedRuns = normalizeRunMap(runMap, {});
    expect(normalizedRuns).toHaveLength(3);
    expect(normalizedRuns[1]).toMatchObject({ start: 2, end: 4, variable: 'pageNumber' });

    // 변수 토큰 구간 [2, 4) 원자 삭제
    const afterDelete = deleteTextFromInline(content, 2, 2);
    expect(afterDelete).toEqual(['앞  뒤']);

    // 경계에 일반 텍스트 삽입 시 변수 런과 분리 유지
    const afterInsert = insertTextIntoInline(content, 2, 'X');
    expect(afterInsert).toEqual(['앞 X', { content: '12', variable: 'pageNumber' }, ' 뒤']);
    const runsAfterInsert = runMapFromContent(afterInsert);
    expect(runsAfterInsert.some((r) => r.variable === 'pageNumber')).toBe(true);
    expect(plainToInline(inlineToPlain(afterInsert).text, runsAfterInsert).length).toBeGreaterThanOrEqual(2);
  });

  it('navigateArrowLeft / navigateArrowRight가 다중 글자 변수 토큰을 건너뛰어 원자 이동한다', () => {
    const content = ['앞 ', { content: '123', variable: 'pageNumber' as const }, ' 뒤'];
    const { text, runMap } = inlineToPlain(content);
    // "앞 123 뒤": '123'은 [2, 5)
    const cursor: { offset: number; bias: 'start' | 'end'; selection: unknown } = {
      offset: 2,
      bias: 'start',
      selection: null,
    };
    const fakeMapper = {
      findVisualLineBounds: () => ({ start: 0, end: text.length }),
    } as unknown as TextEditCoordinateMapper;
    const makeCtx = (): NavContext => ({
      content: text,
      offset: cursor.offset,
      hasShortcut: false,
      isShift: false,
      cursor,
      mapper: fakeMapper,
      isThreadtextFrame: false,
      cursorMaxOffset: () => null,
      extendSelection: () => {},
      releasePendingOnCursorMove: () => false,
      transferCursorAcrossThreadBoundary: () => false,
      extendSelectionAcrossThreadBoundary: () => false,
      computeVerticalOffset: () => null,
      threadBoundaryDown: () => null,
      threadBoundaryUp: () => null,
      findLineStart: () => 0,
      findLineEnd: () => text.length,
      getLogicalLineStart: () => 0,
      getEndKeyOffset: () => text.length,
      syncTextareaSelection: () => {},
      updateCursorPosition: () => {},
      updateSelection: () => {},
      emitStyleChange: () => {},
      notifyCursorMove: () => {},
      snapVariableOffset: (targetOffset, dir) => {
        const hit = runMap.find((e) => e.variable !== undefined && targetOffset > e.start && targetOffset < e.end);
        if (!hit) return targetOffset;
        return dir === 'left' ? hit.start : hit.end;
      },
    });

    navigateArrowRight(makeCtx());
    expect(cursor.offset).toBe(5);

    navigateArrowLeft(makeCtx());
    expect(cursor.offset).toBe(2);
  });

  it('buildMasterEditViewData는 변수 미리보기를 [쪽번호]/[전체쪽수]/[섹션이름]으로 설정하고 TextFrameEngine은 variableRects와 drawList.variables를 산출한다', async () => {
    const font = FontLoaderEngineImpl.create();
    await font.init([{ family: 'sans-serif', ttfFilename: '', base64Data: '' }]);
    const color = ColorRegistryEngineImpl.create();
    color.init({});

    const master: MasterPageData = {
      id: 'm1',
      prefix: 'A',
      name: '마스터',
      pages: [
        makePage('ms1', {
          children: [
            {
              id: 'mf1',
              type: 'frame',
              position: 'absolute',
              left: 10,
              top: 10,
              width: 150,
              height: 20,
              children: {
                type: 'text-frame',
                id: 'mtf1',
                content: [
                  { content: '§', variable: 'sectionName' },
                  ' ',
                  { content: '#', variable: 'pageNumber' },
                  '/',
                  { content: '##', variable: 'pageCount' },
                ],
                column: [150],
                gap: [],
                paragraphStyle: {},
                textStyle: {},
              },
            },
          ],
        }),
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
      pages: [makePage('p1', { masterId: 'm1' })],
    };

    const viewDoc = buildMasterEditViewData(doc, 'm1');
    expect(viewDoc).not.toBeNull();
    expect(viewDoc!._masterVariableContext).toEqual({
      pageNumber: '[쪽번호]',
      pageCount: '[전체쪽수]',
      sectionName: '[섹션이름]',
      chapterNumber: '[장번호]',
    });

    const engine = DocumentEngine.create(viewDoc!, font, color, 96 / 25.4);
    const pe = PageEngine.create(viewDoc!.pages![0]!, font, color, 96 / 25.4);
    pe.layout(viewDoc!.pages![0]!.children ?? []);
    engine.adoptPageEngines([pe]);
    engine.layout();

    const text = pe.printPostData
      .filter((d) => d.data.type === 'text-frame' && Array.isArray(d.chars))
      .flatMap((d) => d.chars!.map((c) => c.char))
      .join('');
    expect(text).toContain('[섹션이름] [쪽번호]/[전체쪽수]');

    const tfEngine = pe.collectVisibleTextFrameEngines()[0]!;
    expect(tfEngine.hasVariableRects).toBe(true);
    const varRects = tfEngine.columnContents[0]?.[0]?.parts[0]?.variableRects;
    expect(varRects?.map((r) => r.kind)).toEqual(['sectionName', 'pageNumber', 'pageCount']);
    expect(varRects?.every((r) => r.width > 0 && r.height > 0)).toBe(true);
    expect(tfEngine.drawList.variables?.map((v) => v.varKind)).toEqual([
      'sectionName',
      'pageNumber',
      'pageCount',
    ]);

    // lineSpans 재사용 경로에서도 variables 명령이 보존된다
    const prevList = tfEngine.drawList;
    const reusedList = buildTextFrameDrawList(tfEngine, prevList);
    expect(reusedList.variables?.map((v) => v.varKind)).toEqual([
      'sectionName',
      'pageNumber',
      'pageCount',
    ]);

    // 변수 런 제거 시 hasVariableRects 및 variableRects가 초기화된다
    tfEngine.textContent = 'plain text';
    tfEngine.layoutText();
    expect(tfEngine.hasVariableRects).toBe(false);
    expect(tfEngine.columnContents[0]?.[0]?.parts[0]?.variableRects).toBeUndefined();
    expect(tfEngine.drawList.variables).toBeUndefined();
  });
});

describe('ArrowLeft 라인 시작 주차 (ArrowRight atLastChar 주차와 대칭)', () => {
  /** 가짜 엔진 라인 레인지 — startOffset(논리 시작)와 firstVisible/lastVisible(가시 범위). */
  type FakeLine = { startOffset: number; firstVisible: number | null; lastVisible: number | null; };

  /**
   * navigateArrowLeft 단위 테스트 하네스 — 엔진 라인 소속 규칙
   * (sourceOffset >= startOffset인 마지막 라인 소속, 빈 라인은 bounds null)과
   * `_getLineEndSourceOffset`의 경계 규칙(\n 블록은 nextStart-1, 소프트 래핑은
   * nextStart)을 미러한다. 실제 컨트롤러는 keydown마다 새 NavContext를
   * 만들므로 press()도 매번 새 ctx를 만든다 (커서는 공유 참조).
   *
   * @param opts - 픽스처 (content·라인 레인지·커서·스레드 프레임 contentFrom·이관 결과)
   * @returns press(Left 1회)·이관 호출 기록·커서 참조
   */
  const makeHarness = (opts: {
    content: string;
    lines: FakeLine[];
    cursor: { offset: number; bias: 'start' | 'end'; selection: unknown };
    threadContentFrom?: number;
    transferResult?: boolean;
  }) => {
    const transfers: Array<'left' | 'right' | null> = [];
    const lineIndexOf = (off: number): number => {
      for (let i = opts.lines.length - 1; i >= 0; i--) {
        if (off >= opts.lines[i].startOffset) return i;
      }
      return -1;
    };
    const lineEndOf = (idx: number): number => {
      const next = opts.lines[idx + 1];
      if (!next) return opts.content.length;
      const nextStart = next.startOffset;
      return opts.content[nextStart - 1] === '\n' ? nextStart - 1 : nextStart;
    };
    const from = opts.threadContentFrom;
    const buildCtx = (): NavContext => ({
      content: opts.content,
      offset: opts.cursor.offset,
      hasShortcut: false,
      isShift: false,
      cursor: opts.cursor,
      mapper: {
        findVisualLineBounds: (sourceOffset: number) => {
          const idx = lineIndexOf(sourceOffset);
          const line = idx >= 0 ? opts.lines[idx] : null;
          if (!line || line.firstVisible === null || line.lastVisible === null) return null;
          return { start: line.firstVisible, end: line.lastVisible + 1 };
        },
      } as unknown as TextEditCoordinateMapper,
      isThreadtextFrame: from !== undefined,
      cursorMaxOffset: () => null,
      extendSelection: () => {},
      releasePendingOnCursorMove: () => false,
      transferCursorAcrossThreadBoundary: (dir) => {
        transfers.push(dir);
        return opts.transferResult ?? false;
      },
      extendSelectionAcrossThreadBoundary: () => false,
      computeVerticalOffset: () => null,
      threadBoundaryDown: () => null,
      threadBoundaryUp: () => (from !== undefined && from > 0 ? from : null),
      findLineStart: (content, offset) => content.lastIndexOf('\n', offset - 1) + 1,
      findLineEnd: (content, offset) => {
        const nl = content.indexOf('\n', offset);
        return nl === -1 ? content.length : nl;
      },
      getLogicalLineStart: (off) => {
        const idx = lineIndexOf(off);
        return idx >= 0 ? opts.lines[idx].startOffset : off;
      },
      getEndKeyOffset: (off) => {
        const idx = lineIndexOf(off);
        return idx >= 0 ? lineEndOf(idx) : off;
      },
      syncTextareaSelection: () => {},
      updateCursorPosition: () => {},
      updateSelection: () => {},
      emitStyleChange: () => {},
      notifyCursorMove: () => {},
    });
    return {
      cursor: opts.cursor,
      transfers,
      press: () => navigateArrowLeft(buildCtx()),
    };
  };

  it('소프트 래핑 라인 시작에서 Left — 이전 라인 끝(경계)으로 주차 후 마지막 글자로 교차', () => {
    // "abcdefghij": line0 = a..g(0~6), line1 = h..j(7~9) — 경계 7 공유
    const h = makeHarness({
      content: 'abcdefghij',
      lines: [
        { startOffset: 0, firstVisible: 0, lastVisible: 6 },
        { startOffset: 7, firstVisible: 7, lastVisible: 9 },
      ],
      cursor: { offset: 7, bias: 'start', selection: null },
    });

    h.press();
    expect(h.cursor.offset).toBe(7); // 주차 — 경계 offset 유지, bias 전환
    expect(h.cursor.bias).toBe('end');

    h.press();
    expect(h.cursor.offset).toBe(6); // 교차 — 이전 라인 마지막 글자 'g'
    expect(h.cursor.bias).toBe('start');
  });

  it('\\n 블록 라인 시작에서 Left — \\n 위치로 주차 후 이전 라인 마지막 글자로 교차', () => {
    // "ABCDEFG\nXYZ": line0 = A..G(0~6)+\n(7), line1 = X..Z(8~10)
    const h = makeHarness({
      content: 'ABCDEFG\nXYZ',
      lines: [
        { startOffset: 0, firstVisible: 0, lastVisible: 6 },
        { startOffset: 8, firstVisible: 8, lastVisible: 10 },
      ],
      cursor: { offset: 8, bias: 'start', selection: null },
    });

    h.press();
    expect(h.cursor.offset).toBe(7); // 주차 — 이전 라인 End 착지(\n 위치)
    expect(h.cursor.bias).toBe('end');

    h.press();
    expect(h.cursor.offset).toBe(6); // 교차 — 'G'
    expect(h.cursor.bias).toBe('start');
  });

  it('offset 0에서 Left — 제자리, bias start 유지 (제자리 end 오염 금지)', () => {
    const h = makeHarness({
      content: 'abc',
      lines: [{ startOffset: 0, firstVisible: 0, lastVisible: 2 }],
      cursor: { offset: 0, bias: 'start', selection: null },
    });

    h.press();
    expect(h.cursor.offset).toBe(0);
    expect(h.cursor.bias).toBe('start');
  });

  it('스레드 프레임 첫 라인 시작에서 Left — 주차하지 않고 이관에 위임', () => {
    // 프레임 coverage [5, 20) — 첫 라인 시작 5는 이전 라인이 없다
    const h = makeHarness({
      content: '0123456789abcdefghij',
      lines: [{ startOffset: 5, firstVisible: 5, lastVisible: 12 }],
      cursor: { offset: 5, bias: 'start', selection: null },
      threadContentFrom: 5,
      transferResult: true,
    });

    h.press();
    expect(h.cursor.offset).toBe(5);
    expect(h.cursor.bias).toBe('start');
    expect(h.transfers).toEqual(['left']);
  });

  it('스레드 프레임 내부 라인 시작에서 Left — 프레임 안 이전 라인 끝으로 주차', () => {
    // 프레임 coverage [5, 20): f-line0 = 5~12, f-line1 = 13~19
    const h = makeHarness({
      content: '0123456789abcdefghij',
      lines: [
        { startOffset: 5, firstVisible: 5, lastVisible: 12 },
        { startOffset: 13, firstVisible: 13, lastVisible: 19 },
      ],
      cursor: { offset: 13, bias: 'start', selection: null },
      threadContentFrom: 5,
    });

    h.press();
    expect(h.cursor.offset).toBe(13); // 주차 — 경계 offset 유지
    expect(h.cursor.bias).toBe('end');
    expect(h.transfers).toEqual(['left']); // 이관 시도했으나 coverage 내부 → false

    h.press();
    expect(h.cursor.offset).toBe(12); // 교차 — f-line0 마지막 글자
    expect(h.cursor.bias).toBe('start');
  });

  it('소프트 래핑 trailing space 라인에서 Left — 주차(경계 = End 착지 ≠ 가시 끝) 후 교차', () => {
    // "XXXX YYYY": line0 = X×4(0~3) + trailing space(4, 가시 범위에서 제외 —
    // visible end 4), line1 = Y×4(5~8), 경계 = 5. 주차 목표는 End 착지(5)라
    // 가시 끝(4)과 다르다 — 가시 끝과 비교하는 재판정은 이 케이스에서 'start'로
    // 강등되어 제자리 무한 no-op가 재현된다 (사용자 보고 결함).
    const h = makeHarness({
      content: 'XXXX YYYY',
      lines: [
        { startOffset: 0, firstVisible: 0, lastVisible: 3 },
        { startOffset: 5, firstVisible: 5, lastVisible: 8 },
      ],
      cursor: { offset: 5, bias: 'start', selection: null },
    });

    h.press();
    expect(h.cursor.offset).toBe(5); // 주차 — End 착지(경계), bias 'end'
    expect(h.cursor.bias).toBe('end');

    h.press();
    expect(h.cursor.offset).toBe(4); // 교차 1 — trailing space 위치 (Right의 space 정차와 대칭)
    expect(h.cursor.bias).toBe('start');

    h.press();
    expect(h.cursor.offset).toBe(3); // 교차 2 — 마지막 가시 글자 'X'
    expect(h.cursor.bias).toBe('start');
  });

  it('\\n 블록 trailing space("ABC \\nXYZ") 라인에서 Left — \\n 위치로 주차', () => {
    // endOfBlock 라인은 trailing space를 가시 범위에 유지하므로(lastVisible 3)
    // 가시 끝(4) === \\n 위치 === End 착지 — 주차·교차 모두 정상.
    const h = makeHarness({
      content: 'ABC \nXYZ',
      lines: [
        { startOffset: 0, firstVisible: 0, lastVisible: 3 },
        { startOffset: 5, firstVisible: 5, lastVisible: 7 },
      ],
      cursor: { offset: 5, bias: 'start', selection: null },
    });

    h.press();
    expect(h.cursor.offset).toBe(4); // 주차 — \n 위치(End 착지)
    expect(h.cursor.bias).toBe('end');

    h.press();
    expect(h.cursor.offset).toBe(3); // 교차 — trailing space
    expect(h.cursor.bias).toBe('start');
  });
});
