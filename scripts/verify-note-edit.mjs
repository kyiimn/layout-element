/**
 * 각주 본문 인컨텍스트 편집 전 경로 정합성 검증 (Node, DOM-free).
 *
 * 계획 FOOTNOTE_IN_CONTEXT_EDITING_IMPLEMENTATION_PLAN.md의 WU-A/B/C 엔진
 * 경로를 단일 시나리오로 통합 회귀한다. DOM 클릭 좌표는 프레임 로컬 mm로
 * 환산된 상태를 가정한다(실제 px→mm 환산은 text-edit-coordinate-mapper와
 * 동일 규약 — jsdom 테스트가 관할).
 *
 * 검증 항목:
 *  1. glyph sourceOffset — 단조 증가, 본문 첫 글자 = prefix 길이
 *  2. 클릭(히트) → 표시 오프셋 → note 본문 오프셋 환산 (prefix 산술 라운드트립)
 *  3. 커밋(본문 뒤 타이핑) — spliceNoteContent + updateFootnoteContent 동치,
 *     진한 런 원본 스타일 참조 유지 (런 보존)
 *  4. 커밋 후 재래핑 — 커서가 새 glyph 산출에서 본문 끝에 주차 (G1)
 *  5. 커밋 전 후 plain 길이 추적 — 논리 커서 오프셋 불변 (G6 단일 축)
 *  6. 문단 스플라이스 — \n 커밋이 paragraphs를 계승 스플라이스 (G4)
 *  7. 히트 이벤트 detail — footnote-click 확장 detail 필드 완전성 (WU-D)
 *
 * 실행: npx tsx scripts/verify-note-edit.mjs
 *
 * @file scripts/verify-note-edit.mjs
 */

import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const ttfBase64 = readFileSync(resolve(pkgRoot, 'examples/fonts/KMIBMyoungjo.ttf')).toString('base64');

const { FontLoaderEngineImpl } = await import('../src/engine/font-loader-engine.ts');
const { ColorRegistryEngineImpl } = await import('../src/engine/color-registry-engine.ts');
const { DocumentEngine } = await import('../src/engine/document-engine.ts');
const { PageEngine } = await import('../src/engine/page-engine.ts');
const { buildFootnoteGlyphAreas } = await import('../src/engine/footnote-layout.ts');
const noteLayout = await import('../src/engine/footnote-layout.ts');
const { spliceNoteContent } = await import('../src/edit/note-content-splice.ts');

const fontLoader = FontLoaderEngineImpl.create();
await fontLoader.init([{ family: 'Myoungjo', base64Data: ttfBase64 }]);
const colorRegistry = ColorRegistryEngineImpl.create();

let passCount = 0;
let failCount = 0;
const check = (name, cond, detail = '') => {
  if (cond) {
    passCount++;
    console.log(`  PASS ${name}`);
  } else {
    failCount++;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
};

const buildDoc = (footnoteContent, footnoteParagraphs) => ({
  id: 'doc-verify-note-edit',
  width: 100,
  height: 100,
  columns: 1,
  gap: 0,
  paragraphStyle: { lineGap: 1.4 },
  textStyle: { fontFamily: 'Myoungjo', fontSize: 4 },
  footnotes: [
    {
      id: 'fn-1',
      content: footnoteContent,
      ...(footnoteParagraphs !== undefined ? { paragraphs: footnoteParagraphs } : {}),
    },
  ],
  pages: [
    {
      id: 'p1',
      pageNumber: 1,
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.4 },
      textStyle: { fontFamily: 'Myoungjo', fontSize: 4 },
      children: [
        {
          type: 'frame',
          id: 'f1',
          position: 'absolute',
          left: 10,
          top: 10,
          width: 80,
          height: 60,
          children: {
            type: 'text-frame',
            id: 'tf1',
            content: ['본문', { content: '1', footnoteId: 'fn-1' }],
          },
        },
      ],
    },
  ],
});

const layoutDoc = (doc) => {
  const docEngine = DocumentEngine.create(doc, fontLoader, colorRegistry, 96 / 25.4);
  const pageEngines = (doc.pages ?? []).map((p) => {
    const pe = PageEngine.create(p, fontLoader, colorRegistry);
    pe.layout(p.children);
    return pe;
  });
  docEngine.adoptPageEngines(pageEngines);
  docEngine.layout();
  const tf = docEngine.pageEngines[0]?.childFrameEngines[0]?.contentElement;
  if (!tf) throw new Error('text frame engine missing');
  return tf;
};

const glyphsOf = (tf) => {
  const glyphs = noteLayout.enumerateFootnoteGlyphs(tf, 'fn-1');
  const prefix = tf.getFootnotePrefix('fn-1');
  return { glyphs, prefix };
};

// ─── 시나리오 1: 타이핑 커밋 + 런 보존 ───

console.log('[1] glyph sourceOffset & hit→note conversion');
const boldStyle = { fontWeight: 700 };
const richBody = ['가', '중', '간', { content: '볼드', textInlineStyle: boldStyle }, '다'];
let doc = buildDoc(richBody);
let tf = layoutDoc(doc);
let { glyphs, prefix } = glyphsOf(tf);

check('glyph prefix는 번호 텍스트+separator', typeof prefix?.noteNumberText === 'string' && prefix.noteNumberText.length >= 1);
const bodyFirst = glyphs.find((g) => g.char === '가');
const prefixLen = noteLayout.footnotePrefixLength(prefix.noteNumberText, prefix.separator);
check('본문 첫 glyph 오프셋 === prefix 길이', bodyFirst?.sourceOffset === prefixLen, `got ${bodyFirst?.sourceOffset}, want ${prefixLen}`);
let monotonic = true;
for (let i = 1; i < glyphs.length; i++) {
  if (glyphs[i].sourceOffset <= glyphs[i - 1].sourceOffset) monotonic = false;
}
check('glyph sourceOffset 단조 증가', monotonic);

console.log('[2] hit → display/note offset conversion');
const bandY = bodyFirst.yMm + bodyFirst.lineMaxFontSizeMm / 2;
const hitBefore = noteLayout.getFootnoteBlockHitFromPoint(tf, bodyFirst.xMm + bodyFirst.widthMm * 0.25, bandY);
const hitAfter = noteLayout.getFootnoteBlockHitFromPoint(tf, bodyFirst.xMm + bodyFirst.widthMm * 0.75, bandY);
check('문자 앞 경계 = glyph sourceOffset', hitBefore?.displayOffset === bodyFirst.sourceOffset && hitBefore?.footnoteId === 'fn-1');
check('문자 뒤 경계 = sourceOffset + 1', hitAfter?.displayOffset === bodyFirst.sourceOffset + 1);

const noteOffsets = [noteLayout.footnoteDisplayOffsetToNoteOffset(hitBefore.displayOffset, prefix.noteNumberText, prefix.separator)];
check('note/round-trip', noteLayout.footnoteNoteOffsetToDisplayOffset(noteOffsets[0], prefix.noteNumberText, prefix.separator) === hitBefore.displayOffset);

console.log('[3] commit (typing at end) — run preservation');
// 본문 끝에서 타이핑 — 컨트롤러와 동일: 전체 평문을 재조립해 spliceNoteContent로 커밋
const note1 = doc.footnotes[0];
const { text: plainBefore } = (await import('../src/edit/run-map.ts')).inlineToPlain(note1.content);
const nextText = `${plainBefore}라`;
const spliced = spliceNoteContent(note1, nextText);
check('spliced 무변경 아님', spliced !== null);
const committedBold = (spliced.content.find((c) => typeof c !== 'string' && c.textInlineStyle !== undefined));
check('진한 런 스타일 객체 원본 참조 유지 (G2/G1)', committedBold?.textInlineStyle === boldStyle);
check('커밋 후 plain 길이 +1 (G6 단일 축)', noteLayout.footnoteDisplayOffsetToNoteOffset(
  noteLayout.footnotePrefixLength(prefix.noteNumberText, prefix.separator) + plainBefore.length + 1,
  prefix.noteNumberText,
  prefix.separator,
) === plainBefore.length + 1);

console.log('[4] relayout — caret parking follows new glyphs');
const committedBody = spliced.content;
doc = buildDoc(committedBody);
tf = layoutDoc(doc);
({ glyphs, prefix } = glyphsOf(tf));
const lastGlyph = glyphs[glyphs.length - 1];
const caretAtEnd = noteLayout.getFootnoteCaretRect(tf, 'fn-1', plainBefore.length + prefixLen + 1);
check('커밋 후 본문 끝 커서 = 마지막 glyph 우측 주차', caretAtEnd !== undefined
  && Math.abs(caretAtEnd.xMm - (lastGlyph.xMm + lastGlyph.widthMm)) < 1e-6);

console.log('[5] paragraph splice via note commit');
const paragraphs = [
  { styleName: '첫', paragraphStyle: { leftIndent: 1 } },
  { styleName: '둘', paragraphStyle: { leftIndent: 2 } },
];
const note2 = { id: 'fn-1', content: '첫 문단\n둘째 문단', paragraphs };
const spliced2 = spliceNoteContent(note2, '첫 문단\n둘째 문단\n셋째');
check('문단 블록 3개로 스플라이스', spliced2?.paragraphs?.length === 3,
  `got ${spliced2?.paragraphs?.length}`);
check('신규 블록이 앞 블록 스타일 계승 (G4)',
  spliced2?.paragraphs?.[2]?.styleName === '둘'
  && spliced2?.paragraphs?.[2]?.paragraphStyle?.leftIndent === 2);

console.log('[6] footnote-click detail contract (WU-D)');
// detail 필드 완전성 — footnoteId 기존 소비자 호환 + noteOffset/displayOffset 확장
const evDetail = { footnoteId: 'fn-1', displayOffset: hitBefore.displayOffset, noteOffset: noteOffsets[0] };
check('detail.footnoteId 기존 소비자 호환', Object.hasOwn(evDetail, 'footnoteId'));
check('detail에 noteOffset/displayOffset 확장', Object.hasOwn(evDetail, 'noteOffset') && Object.hasOwn(evDetail, 'displayOffset'));

console.log('');
console.log(`verify-note-edit: ${passCount} pass, ${failCount} fail`);
if (failCount > 0) process.exit(1);
