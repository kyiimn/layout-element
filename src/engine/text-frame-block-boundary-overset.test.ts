import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DocumentEngine } from './document-engine';
import { PageEngine } from './page-engine';
import { FontLoaderEngineImpl } from './font-loader-engine';
import { ColorRegistryEngineImpl } from './color-registry-engine';
import { detectOversetText } from './overset-report';
import { TextFrameEngine } from './text-frame-engine';
import type { DocumentData, FrameData } from '../types';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FONT_BASE64 = readFileSync(
  resolve(__dirname, '../../examples/fonts/KMIBMyoungjo.ttf'),
).toString('base64');

const PARAGRAPH = '가나다라 마바사아';
const PARAGRAPH_CHARS = PARAGRAPH.length;
/** 폭 60mm·높이 30mm·fontSize 5mm·행간 1.5 프레임에 들어가는 한 줄 문단 수. */
const VISIBLE_PARAGRAPHS = 4;

const paragraphs = (count: number): string => Array.from({ length: count }, () => PARAGRAPH).join('\n');

const frame = (
  id: string,
  top: number,
  content: string,
  textFrame: { column?: number[]; gap?: number[] } = {},
): FrameData => ({
  type: 'frame',
  id: `f-${id}`,
  position: 'absolute',
  left: 10,
  top,
  width: 60,
  height: 30,
  children: { type: 'text-frame', id, content, ...textFrame },
});

const documentOf = (children: FrameData[], story?: { ids: string[]; content: string }): DocumentData => ({
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: { lineGap: 1.5, lineGapMode: 'ratio' },
  textStyle: { fontFamily: 'sans-serif', fontSize: 5 },
  ...(story !== undefined && {
    stories: [{ id: 'story-1', textFrameIds: story.ids, content: story.content }],
  }),
  pages: [{
    id: 'p1', width: 210, height: 297, columns: 1, gap: 0,
    paragraphStyle: { lineGap: 1.5, lineGapMode: 'ratio' },
    textStyle: { fontFamily: 'sans-serif', fontSize: 5 },
    children,
  }],
});

describe('TextFrameEngine: 문단 경계에서 시작하는 넘침', () => {
  let fonts: FontLoaderEngineImpl;
  let colors: ColorRegistryEngineImpl;

  beforeAll(async () => {
    fonts = FontLoaderEngineImpl.create();
    await fonts.init([{ family: 'sans-serif', base64Data: FONT_BASE64 }]);
    colors = ColorRegistryEngineImpl.create();
    colors.init({ black: { c: 0, m: 0, y: 0, k: 255 } });
  });

  const layout = (doc: DocumentData): ((id: string) => TextFrameEngine) => {
    const engine = DocumentEngine.create(doc, fonts, colors, 0);
    const pages = (doc.pages ?? []).map((page) => {
      const pageEngine = PageEngine.create(page, fonts, colors, 0);
      pageEngine.layout(page.children ?? []);
      return pageEngine;
    });
    engine.adoptPageEngines(pages);
    engine.layout();
    return (id) => {
      const found = engine.findEngineById(id);
      if (!(found instanceof TextFrameEngine)) throw new Error(`text frame not found: ${id}`);
      return found;
    };
  };

  it('단독 프레임: 숨은 문단의 글자 수를 overflow로 센다', () => {
    const tf = layout(documentOf([frame('tf', 10, paragraphs(6))]))('tf');
    expect(tf.totalChars).toBe(6 * PARAGRAPH_CHARS);
    expect(tf.visibleChars).toBe(VISIBLE_PARAGRAPHS * PARAGRAPH_CHARS);
    expect(tf.overflow).toBe(2 * PARAGRAPH_CHARS);
    expect(tf.hasOverflow).toBe(true);
  });

  it('딱 맞는 본문은 넘침이 아니다', () => {
    const tf = layout(documentOf([frame('tf', 10, paragraphs(VISIBLE_PARAGRAPHS))]))('tf');
    expect(tf.overflow).toBe(0);
    expect(tf.hasOverflow).toBe(false);
  });

  it('숨은 줄이 빈 문단뿐이면 글자 넘침이 아니다', () => {
    const tf = layout(documentOf([frame('tf', 10, `${paragraphs(VISIBLE_PARAGRAPHS)}\n\n`)]))('tf');
    expect(tf.overflow).toBe(0);
  });

  it('문단 중간에서 넘친 뒤 이어지는 문단도 센다', () => {
    const overflowOf = (content: string): number =>
      layout(documentOf([frame('tf', 10, content)]))('tf').overflow;
    const longParagraph = PARAGRAPH.repeat(12);
    const longOnly = overflowOf(longParagraph);
    expect(longOnly).toBeGreaterThan(0);
    expect(overflowOf(`${longParagraph}\n${paragraphs(3)}`)).toBe(longOnly + 3 * PARAGRAPH_CHARS);
  });

  it('다단: 마지막 단에서 문단 경계로 넘쳐도 센다', () => {
    const tf = layout(documentOf([
      frame('tf', 10, Array.from({ length: 11 }, () => '가나').join('\n'), { column: [28, 28], gap: [4] }),
    ]))('tf');
    expect(tf.visibleChars).toBe(2 * VISIBLE_PARAGRAPHS * 2);
    expect(tf.overflow).toBe(tf.totalChars - tf.visibleChars);
  });

  it('다시 배치해도 값이 누적되지 않는다', () => {
    const tf = layout(documentOf([frame('tf', 10, paragraphs(6))]))('tf');
    tf.textContent = paragraphs(7);
    tf.layoutText();
    expect(tf.overflow).toBe(3 * PARAGRAPH_CHARS);
    tf.textContent = paragraphs(VISIBLE_PARAGRAPHS);
    tf.layoutText();
    expect(tf.overflow).toBe(0);
  });

  it('스레드 마지막 프레임: overflow와 tail 오프셋을 기록한다', () => {
    const content = paragraphs(12);
    const get = layout(documentOf(
      [frame('head', 10, ''), frame('tail', 60, '')],
      { ids: ['head', 'tail'], content },
    ));
    const paragraphStride = PARAGRAPH_CHARS + 1;
    expect(get('head').overflowContentFrom).toBe(VISIBLE_PARAGRAPHS * paragraphStride);
    const tail = get('tail');
    expect(tail.contentFrom).toBe(VISIBLE_PARAGRAPHS * paragraphStride);
    expect(tail.overflowContentFrom).toBe(2 * VISIBLE_PARAGRAPHS * paragraphStride);
    expect(tail.overflow).toBe(4 * PARAGRAPH_CHARS);
    expect(tail.overflowContent.map((run) => (typeof run === 'string' ? run : run.content)).join(''))
      .toBe(paragraphs(4));
  });

  it('detectOversetText가 두 경우를 모두 보고한다', () => {
    const single = detectOversetText(documentOf([frame('tf', 10, paragraphs(6))]), fonts, colors);
    expect(single.frames.map((f) => f.frameId)).toEqual(['tf']);
    const threaded = detectOversetText(documentOf(
      [frame('head', 10, ''), frame('tail', 60, '')],
      { ids: ['head', 'tail'], content: paragraphs(12) },
    ), fonts, colors);
    expect(threaded.frames.map((f) => f.frameId)).toContain('tail');
  });
});
