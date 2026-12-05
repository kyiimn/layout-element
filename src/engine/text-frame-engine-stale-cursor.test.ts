import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PageEngine } from './page-engine';
import { FontLoaderEngineImpl } from './font-loader-engine';
import { ColorRegistryEngineImpl } from './color-registry-engine';
import type { TextFrameEngine } from './text-frame-engine';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FONT_BASE64 = readFileSync(
  resolve(__dirname, '../../examples/fonts/KMIBMyoungjo.ttf'),
).toString('base64');

const createEngine = async (content: string, height = 60): Promise<TextFrameEngine> => {
  const fonts = FontLoaderEngineImpl.create();
  await fonts.init([{ family: 'sans-serif', base64Data: FONT_BASE64 }]);
  const colors = ColorRegistryEngineImpl.create();
  colors.init({ black: { c: 0, m: 0, y: 0, k: 255 } });

  const page = PageEngine.create(
    {
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.5 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      children: [],
    },
    fonts,
    colors,
  );
  page.layout([
    {
      type: 'frame',
      id: 'f-stale',
      position: 'absolute',
      left: 10,
      top: 20,
      width: 80,
      height,
      children: {
        type: 'text-frame',
        id: 'tf-stale',
        content,
        column: [80],
        gap: [],
        paragraphStyle: { lineGap: 1.5 },
        textStyle: { fontSize: 4 },
      },
    },
  ]);

  return page.findEngineById('tf-stale') as TextFrameEngine;
};

describe('TextFrameEngine: stale layout newline snapshot during pending changes', () => {
  it('preserves consumedNewline snapshot in _ccNewlinesPassedBefore when textContent mutates before layoutText()', async () => {
    const engine = await createEngine('abc\ndef\nghi');

    const dRectBefore = engine.getCharRect(4);
    const eRectBefore = engine.getCharRect(5);
    const gRectBefore = engine.getCharRect(8);
    expect(dRectBefore).not.toBeNull();
    expect(eRectBefore).not.toBeNull();
    expect(gRectBefore).not.toBeNull();
    expect(eRectBefore!.left).toBeGreaterThan(dRectBefore!.left);

    const rangesBefore = engine.cursorLineRanges;
    expect(rangesBefore[0][0].consumedNewline).toBe(true);
    expect(rangesBefore[0][1].consumedNewline).toBe(true);
    expect(rangesBefore[0][2].consumedNewline).toBe(false);

    // Simulate synchronous text mutation during IME compositionupdate before rAF layoutText()
    engine.textContent = 'abcㅎ\ndef\nghi';
    expect(engine.hasPendingChanges).toBe(true);

    // Without consumedNewline snapshot, plain[3] === 'ㅎ' !== '\n' would undercount shift
    // and cause getCharRect(4) to return 'e' (2nd char of paragraph 2) instead of 'd'.
    const dRectStale = engine.getCharRect(4);
    const gRectStale = engine.getCharRect(8);
    expect(dRectStale).not.toBeNull();
    expect(dRectStale!.left).toBeCloseTo(dRectBefore!.left, 4);
    expect(dRectStale!.top).toBeCloseTo(dRectBefore!.top, 4);
    expect(gRectStale).not.toBeNull();
    expect(gRectStale!.left).toBeCloseTo(gRectBefore!.left, 4);
    expect(gRectStale!.top).toBeCloseTo(gRectBefore!.top, 4);
  });

  it('warms walk cache on preserveThreadWindowShift() so subsequent pending mutation preserves consumedNewline', async () => {
    const engine = await createEngine('head\nabc\ndef\nghi\njkl\nmno\npqr\nstu\nvwx\nyz', 18);
    engine.updateThreadContext({ contentFrom: 5, isThreadtextFrame: true, threadTail: false });
    engine.layoutText();
    expect(engine.overflowContentFrom).toBeGreaterThan(0);

    const dRectBefore = engine.getCharRect(4);
    expect(dRectBefore).not.toBeNull();

    // Upstream insertion shifts this frame's window by +1 without re-running layoutText()
    engine.textContent = 'headX\nabc\ndef\nghi\njkl\nmno\npqr\nstu\nvwx\nyz';
    expect(engine.preserveThreadWindowShift(6, 1)).toBe(true);
    expect(engine.hasPendingChanges).toBe(false);

    // Mutate textContent before any lazy cursorLineRanges/layoutText() call
    engine.textContent = 'headX\nabcㅎ\ndef\nghi\njkl\nmno\npqr\nstu\nvwx\nyz';
    expect(engine.hasPendingChanges).toBe(true);

    const dRectStale = engine.getCharRect(4);
    expect(dRectStale).not.toBeNull();
    expect(dRectStale!.left).toBeCloseTo(dRectBefore!.left, 4);
    expect(dRectStale!.top).toBeCloseTo(dRectBefore!.top, 4);
  });
});
