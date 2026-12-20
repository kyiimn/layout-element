/**
 * 명명 스타일 시스템(docs/named-style-system.md) 엔진 계층 검증.
 *
 * DOM 없이 Node에서 실행되는 계층만 검증한다 — 해석(resolveNamedStyle),
 * 엔진 fold(문서 상속 → named → 오버라이드), 정의 전파, dangling 폴백,
 * basedOn 체인, byte-identity(omit-when-empty), round-trip.
 *
 * 콤보 4상태·"+" 표시·undo 왕복·편집 중 실시간 반영은 브라우저 검증
 * (`scripts/verify-named-style-browser.mjs`)과 에디터 단위 테스트가 담당한다.
 *
 * 실행: npx tsx scripts/verify-named-style.mjs
 *
 * @file scripts/verify-named-style.mjs
 */

import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const ttfBase64 = readFileSync(resolve(pkgRoot, 'examples/fonts/KMIBMyoungjo.ttf')).toString('base64');

const { FontLoaderEngineImpl } = await import('../src/engine/font-loader-engine.ts');
const { ColorRegistryEngineImpl } = await import('../src/engine/color-registry-engine.ts');
const {
  applyCharacterStyleNameToRange,
  plainToInline,
  inlineToPlain,
  normalizeRunMap,
  spliceParagraphBlocks,
} = await import('../src/edit/run-map.ts');
const { PageEngine } = await import('../src/engine/page-engine.ts');
const { DocumentEngine } = await import('../src/engine/document-engine.ts');
const { resolveNamedStyle } = await import('../src/engine/style-resolver.ts');
const { normalizeDocumentData } = await import('../src/engine/document-normalize.ts');

const fontLoader = FontLoaderEngineImpl.create();
await fontLoader.init([{ family: 'Myoungjo', base64Data: ttfBase64 }]);
const colorRegistry = ColorRegistryEngineImpl.create();
colorRegistry.init({});

let passed = 0;
const failures = [];
const check = (name, cond, detail = '') => {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failures.push(name);
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
};

const TEXT = '가나다라마바사아자차카타파하'.repeat(3);

/**
 * 테스트용 페이지 데이터를 만든다.
 *
 * @param {number} pageNumber - 면 번호
 * @param {Record<string, unknown>[]} children - 프레임 배열
 * @returns {Record<string, unknown>} 페이지 데이터
 * @throws 없음
 */
const page = (pageNumber, children) => ({
  id: `ns-p${pageNumber}`,
  pageNumber,
  width: 190,
  height: 260,
  columns: 6,
  gap: 3,
  paddingTop: 10,
  paddingRight: 10,
  paddingBottom: 10,
  paddingLeft: 10,
  paragraphStyle: { lineGap: 1.2 },
  textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
  children,
});

/**
 * 스타일 레지스트리를 포함한 문서 엔진을 커밋해 만든다.
 *
 * @param {Record<string, unknown>[]} pages - 페이지 데이터 배열
 * @param {Record<string, unknown>[] | undefined} styles - 명명 스타일 레지스트리
 * @returns {import('../src/engine/document-engine.ts').DocumentEngine} 문서 엔진
 * @throws 없음
 */
const buildDocument = (pages, styles) => {
  const docData = {
    id: 'ns-doc',
    pages,
    width: 190,
    height: 260,
    columns: 6,
    gap: 3,
    slotMode: 'positional',
    spreadPages: 1,
    paragraphStyle: { lineGap: 1.2 },
    textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    ...(styles !== undefined && { styles }),
  };
  const pageEngines = pages.map((p) => {
    const pe = PageEngine.create(p, fontLoader, colorRegistry, 3.78);
    pe.layout(p.children ?? []);
    return pe;
  });
  const docEngine = DocumentEngine.create(docData, fontLoader, colorRegistry, 3.78);
  docEngine.adoptPageEngines(pageEngines);
  docEngine.layout();
  docEngine.ensureCommitted();
  return docEngine;
};

/**
 * 단일 텍스트 프레임을 가진 문서를 만들어 문단 엔진의 유효 fontSize를 읽는다.
 *
 * @param {string | undefined} styleName - 프레임 참조 스타일 이름
 * @param {Record<string, unknown> | undefined} frameTextStyle - 프레임 로컬 textStyle
 * @param {Record<string, unknown>[]} styles - 문서 스타일 레지스트리
 * @returns {number} 문단 유효 fontSize
 * @throws 없음
 */
const effectiveFontSize = (styleName, frameTextStyle, styles) => {
  const doc = buildDocument([
    page(1, [{
      type: 'frame', id: 'f1', left: 0, top: 0, width: 6, height: 8,
      children: {
        type: 'text-frame', id: 'p1', content: TEXT,
        ...(styleName !== undefined && { styleName }),
        ...(frameTextStyle !== undefined && { textStyle: frameTextStyle }),
      },
    }]),
  ], styles);
  const pe = doc.findEngineById('p1');
  return pe.effectiveTextStyle.fontSize;
};

console.log('\n=== named style verification ===\n');

console.log('1. resolveNamedStyle 순수 함수');
{
  check('레지스트리 없는 이름 → null', resolveNamedStyle('본문', undefined) === null);
  check('빈 레지스트리 → null', resolveNamedStyle('본문', []) === null);
  check('미등록 이름 → null', resolveNamedStyle('x', [{ name: '본문' }]) === null);

  const direct = resolveNamedStyle('본문', [
    { name: '본문', textStyle: { fontSize: 6 }, paragraphStyle: { lineGap: 1.5 } },
  ]);
  check('직접 참조 — textStyle 필드 병합', direct?.textStyle.fontSize === 6);
  check('직접 참조 — paragraphStyle 필드 병합', direct?.paragraphStyle.lineGap === 1.5);

  const chained = resolveNamedStyle('본문', [
    { name: '기본', textStyle: { fontFamily: 'Myoungjo', fontSize: 5 } },
    { name: '본문', basedOn: '기본', textStyle: { fontSize: 6 } },
  ]);
  check('basedOn 체인 — 부모 필드 통과', chained?.textStyle.fontFamily === 'Myoungjo');
  check('basedOn 체인 — 자식 필드가 부모를 이긴다', chained?.textStyle.fontSize === 6);

  const danglingParent = resolveNamedStyle('본문', [
    { name: '본문', basedOn: '없는부모', textStyle: { fontSize: 6 } },
  ]);
  check('dangling basedOn — 자기 필드는 유지 (크래치 없음)', danglingParent?.textStyle.fontSize === 6);

  const cyclic = resolveNamedStyle('A', [
    { name: 'A', basedOn: 'B', textStyle: { fontSize: 6 } },
    { name: 'B', basedOn: 'A', textStyle: { fontFamily: 'Myoungjo' } },
  ]);
  check('순환 basedOn — 크래치 없이 병합', cyclic?.textStyle.fontSize === 6 && cyclic?.textStyle.fontFamily === 'Myoungjo');

  const selfRef = resolveNamedStyle('A', [{ name: 'A', basedOn: 'A', textStyle: { fontSize: 6 } }]);
  check('자기참조 — 크래치 없이 자기 필드 유지', selfRef?.textStyle.fontSize === 6);

  const deep = Array.from({ length: 40 }, (_, i) => ({ name: `s${i}`, basedOn: i > 0 ? `s${i - 1}` : undefined, textStyle: { fontSize: 4 + i * 0.01 } }));
  const deepResolved = resolveNamedStyle('s39', deep);
  check('깊이 40 체인 — 잘라내고 반환 (크래치 없음)', deepResolved !== null && typeof deepResolved?.textStyle.fontSize === 'number');
}

console.log('\n2. 엔진 fold — 해석 우선순위 (상속 → named → 오버라이드)');
{
  const styles = [
    { name: '본문', textStyle: { fontSize: 6 }, paragraphStyle: { lineGap: 1.5 } },
  ];
  check('named 참조가 상속값을 덮는다', effectiveFontSize('본문', undefined, styles) === 6);
  check('dangling 참조는 상속값 폴백', effectiveFontSize('없는스타일', undefined, styles) === 4);
  check('로컬 오버라이드가 named를 이긴다', effectiveFontSize('본문', { fontSize: 7 }, styles) === 7);
  check('참조 없음은 상속값', effectiveFontSize(undefined, undefined, styles) === 4);
}

console.log('\n3. 정의 전파 (재주입)');
{
  const base = buildDocument([
    page(1, [{
      type: 'frame', id: 'f1', left: 0, top: 0, width: 6, height: 8,
      children: { type: 'text-frame', id: 'p1', content: TEXT, styleName: '본문' },
    }]),
  ], [{ name: '본문', textStyle: { fontSize: 6 } }]);
  check('주입 시점 fontSize 6', base.findEngineById('p1').effectiveTextStyle.fontSize === 6);

  const updated = buildDocument([
    page(1, [{
      type: 'frame', id: 'f1', left: 0, top: 0, width: 6, height: 8,
      children: { type: 'text-frame', id: 'p1', content: TEXT, styleName: '본문' },
    }]),
  ], [{ name: '본문', textStyle: { fontSize: 8 } }]);
  check('정의 변경 후 재주입 시 fontSize 8 (전파)', updated.findEngineById('p1').effectiveTextStyle.fontSize === 8);
}

console.log('\n4. round-trip — 참조 보존 · 값 flatten 없음');
{
  const doc = buildDocument([
    page(1, [{
      type: 'frame', id: 'f1', left: 0, top: 0, width: 6, height: 8,
      children: { type: 'text-frame', id: 'p1', content: TEXT, styleName: '본문' },
    }]),
  ], [{ name: '본문', textStyle: { fontSize: 6 } }]);

  const extractedFrame = doc.extractData.pages[0].children[0];
  const textFrame = extractedFrame.children;
  check('extractData가 styleName 참조를 보존한다', textFrame.styleName === '본문');
  check('extractData에 스타일 값이 flatten되지 않는다', textFrame.textStyle === undefined && textFrame.paragraphStyle === undefined);
  check('문서 styles 레지스트리가 보존된다', Array.isArray(doc.extractData.styles) && doc.extractData.styles.length === 1);

  const serialized = JSON.stringify(doc.extractData);
  const rebuilt = buildDocument([page(1, [extractedFrame])], doc.extractData.styles);
  check('왕복 직렬화가 byte 동일하다', JSON.stringify(rebuilt.extractData) === serialized, `${serialized.length} vs ${JSON.stringify(rebuilt.extractData).length}`);
}

console.log('\n5. byte-identity — omit-when-empty');
{
  const noStyleDoc = buildDocument([
    page(1, [{
      type: 'frame', id: 'f1', left: 0, top: 0, width: 6, height: 8,
      children: { type: 'text-frame', id: 'p1', content: TEXT },
    }]),
  ], undefined);
  const noStyleData = noStyleDoc.extractData;
  check('스타일 미사용 문서는 styles 키를 방출하지 않는다', !('styles' in noStyleData));
  check('스타일 미사용 문서는 colors 키를 방출하지 않는다', !('colors' in noStyleData));
  check('참조 없는 프레임은 styleName 키를 방출하지 않는다', !('styleName' in noStyleData.pages[0].children[0].children));

  const normalized = normalizeDocumentData({ ...noStyleData, styles: [], colors: {} });
  check('빈 styles 배열 주입은 키 소거', !('styles' in normalized));
  check('빈 colors 객체 주입은 키 소거', !('colors' in normalized));

  const deduped = normalizeDocumentData({
    ...noStyleData,
    styles: [
      { name: '본문', textStyle: { fontSize: 6 } },
      { name: '본문', textStyle: { fontSize: 9 } },
      { name: '제목', textStyle: { fontSize: 8 } },
    ],
  });
  check('name 중복 시 첫 등장만 유지', deduped.styles.length === 2 && deduped.styles[0].textStyle.fontSize === 6);
}

console.log('\n6. 오버레이 갱신 시 fold 보존 (결함 1 회귀 방어)');
{
  const doc = buildDocument([
    page(1, [
      {
        type: 'frame', id: 'f1', left: 0, top: 0, width: 6, height: 8,
        children: { type: 'text-frame', id: 'p1', content: TEXT, styleName: '본문' },
      },
      {
        type: 'frame', id: 'overlay', left: 1, top: 1, width: 2, height: 2, zIndex: 10,
        children: { type: 'image', id: 'img', url: '', objectFit: 'fill', textWrapMode: 'frame', originalWidth: 100, originalHeight: 100, x: 0, y: 0, width: 20, height: 20 },
      },
    ]),
  ], [{ name: '본문', textStyle: { fontSize: 8 } }]);

  const pe = doc.findEngineById('p1');
  const frameEngine = doc.findEngineById('f1');
  check('오버레이 갱신 전 fontSize 8', pe.effectiveTextStyle.fontSize === 8, `fontSize=${pe.effectiveTextStyle.fontSize}`);

  doc.pageEngines[0].refreshTextFrameOverlay(frameEngine, true);
  pe.layoutText();
  check('오버레이 갱신 후 fontSize 유지 8 (fold 증발 없음)', pe.effectiveTextStyle.fontSize === 8, `fontSize=${pe.effectiveTextStyle.fontSize}`);

  // 결함 3 방어: fold로 fontSize가 바뀌면 배치 높이가 재계산된다 (문자 y 좌표가 바뀜)
  const rectAfterRefresh = pe.getCharRect(0);
  check('오버레이 갱신 후 문자 rect 산출 (배치 재계산)', rectAfterRefresh !== null && typeof rectAfterRefresh?.top === 'number');
}

console.log('\n7. 정의 재주입 시 텍스트 증발 없음 (결함 3 잔여 엣지케이스)');
{
  const doc = buildDocument([
    page(1, [
      {
        type: 'frame', id: 'f1', left: 0, top: 0, width: 6, height: 8,
        children: { type: 'text-frame', id: 'p1', content: TEXT, styleName: '본문' },
      },
      {
        type: 'frame', id: 'overlay', left: 1, top: 1, width: 2, height: 2, zIndex: 10,
        children: { type: 'image', id: 'img', url: '', objectFit: 'fill', textWrapMode: 'frame', originalWidth: 100, originalHeight: 100, x: 0, y: 0, width: 20, height: 20 },
      },
    ]),
  ], [{ name: '본문', textStyle: { fontSize: 6 } }]);

  const peBefore = doc.findEngineById('p1');
  check('재주입 전 텍스트 배치 (columnContents 비어있지 않음)', peBefore.columnContents.length > 0);

  // 동일 DocumentEngine에 정의 재주입 (fontSize 6 → 8, 같은 styleName)
  doc.data = { ...doc.data, styles: [{ name: '본문', textStyle: { fontSize: 8 } }] };
  doc.adoptPageEngines(doc.pageEngines);
  doc.layout();
  doc.ensureCommitted();

  const peAfter = doc.findEngineById('p1');
  check('재주입 후 fontSize 8', peAfter.effectiveTextStyle.fontSize === 8, `fontSize=${peAfter.effectiveTextStyle.fontSize}`);
  check('재주입 후 텍스트 배치 유지 (증발 없음)', peAfter.columnContents.length > 0, `columns=${peAfter.columnContents.length}`);
}

console.log('\n8. 레지스트리 타입 격리 (paragraph vs character 동명 공존)');
{
  const styles = [
    { name: '강조', textStyle: { fontSize: 6 }, paragraphStyle: { textAlign: 'center' } },
    { name: '강조', type: 'character', textStyle: { fontWeight: 700, color: 'red' }, paragraphStyle: { textAlign: 'right' } },
  ];
  const doc = buildDocument([
    page(1, [{
      type: 'frame', id: 'f1', left: 0, top: 0, width: 6, height: 8,
      children: {
        type: 'text-frame', id: 'p1', styleName: '강조',
        content: ['일반 ', { content: '강조런', characterStyleName: '강조' }],
      },
    }]),
  ], styles);
  const extracted = doc.extractData;
  check('동명 문단/문자 스타일 모두 보존', extracted.styles?.length === 2, `len=${extracted.styles?.length}`);
  const pe = doc.findEngineById('p1');
  check('프레임은 문단 스타일 "강조"만 해석 (fontSize 6)', pe.effectiveTextStyle.fontSize === 6);
  check('런은 문자 스타일 "강조"만 해석 (fontWeight 700)', pe.getEffectiveStyleAt(3).fontWeight === 700);
  check('문자 스타일 paragraphStyle 무시 (textAlign === center)', pe.effectiveParagraphStyle.textAlign === 'center');
}

console.log('\n9. 런 문자 스타일 7층 우선순위 & RunMap 보존');
{
  const doc = buildDocument([
    page(1, [{
      type: 'frame', id: 'f1', left: 0, top: 0, width: 6, height: 8,
      children: {
        type: 'text-frame', id: 'p1',
        content: [
          '앞',
          { content: '중간', characterStyleName: '강조' },
          { content: '직접', characterStyleName: '강조', textInlineStyle: { fontWeight: 400 } },
        ],
      },
    }]),
  ], [{ name: '강조', type: 'character', textStyle: { fontWeight: 700, fontSize: 6 } }]);
  const pe = doc.findEngineById('p1');
  check('문자 스타일 fontWeight 700 적용', pe.getEffectiveStyleAt(1).fontWeight === 700);
  check('직접 오버라이드 400이 문자 스타일 700을 이김', pe.getEffectiveStyleAt(3).fontWeight === 400);
  check('직접 오버라이드 런도 문자 스타일 fontSize 6 상속', pe.getEffectiveStyleAt(3).fontSize === 6);
  const cInfo = pe.getCommonCharacterStyleNameInRange(1, 5);
  check('선택 범위 공통 characterStyleName === "강조"', cInfo.name === '강조' && !cInfo.mixed && cInfo.hasOverride);
  const postChars = pe.printPostData[0]?.chars ?? [];
  check('printPostData에 문자 스타일 fontSize 6 반영', postChars[1]?.fontSize === 6 && postChars[1]?.fontWeight === 700);
}

console.log('\n10. 문단 블록(\\n) 단위 스타일 & 스레딩');
{
  const doc = buildDocument([
    page(1, [
      {
        type: 'frame', id: 'f1', left: 0, top: 0, width: 6, height: 8,
        children: {
          type: 'text-frame', id: 'p1',
          content: '제목줄\n본문첫줄입니다본문첫줄입니다\n인용구',
          paragraphs: [
            { styleName: '제목' },
            { paragraphStyle: { textAlign: 'left', spaceBefore: 2 } },
            { paragraphStyle: { textAlign: 'right', spaceBefore: 3 } },
          ],
        },
      },
      {
        type: 'frame', id: 'f2', left: 0, top: 4, width: 6, height: 4,
        children: { type: 'text-frame', id: 'p2', content: '' },
      },
    ]),
  ], [{ name: '제목', textStyle: { fontSize: 6 }, paragraphStyle: { textAlign: 'center', spaceAfter: 1.5 } }]);
  // 비-스레드 먼저 확인
  const pe = doc.findEngineById('p1');
  check('블록 0 유효 fontSize 6', pe.getEffectiveStyleAt(0).fontSize === 6);
  check('블록 1 유효 fontSize 기본(4)', pe.getEffectiveStyleAt(4).fontSize === 4);
  check('블록 2 유효 textAlign right', pe.getEffectiveParagraphStyleAt(20).textAlign === 'right');
  const col0 = pe.columnContents[0] ?? [];
  check('블록 0 spaceAfter 1.5 기록', col0[0]?.spaceAfter === 1.5);
  const rect0 = pe.getCharRect(0);
  const rect1 = pe.getCharRect(4);
  check('블록 1 Y가 spaceAfter(1.5) + spaceBefore(2) 만큼 아래로 이동', rect0 !== null && rect1 !== null && rect1.top > rect0.top + 6);

  // 스레딩: StoryData.paragraphs가 2번째 프레임으로 feed-forward되는지 검증
  const threadedDoc = buildDocument([
    page(1, [
      {
        type: 'frame', id: 'tf1', left: 0, top: 0, width: 4, height: 1,
        children: { type: 'text-frame', id: 'tp1', content: '' },
      },
      {
        type: 'frame', id: 'tf2', left: 0, top: 2, width: 4, height: 5,
        children: { type: 'text-frame', id: 'tp2', content: '' },
      },
    ]),
  ], [{ name: '제목', textStyle: { fontSize: 6 } }]);
  threadedDoc.data = {
    ...threadedDoc.data,
    stories: [{
      id: 's1',
      textFrameIds: ['tp1', 'tp2'],
      content: '첫블록첫블록첫블록\n둘째블록제목스타일',
      paragraphs: [{}, { styleName: '제목' }],
    }],
  };
  threadedDoc.adoptPageEngines(threadedDoc.pageEngines);
  threadedDoc.layout();
  threadedDoc.ensureCommitted();
  const tp2 = threadedDoc.findEngineById('tp2');
  check('스레드 2번째 프레임이 StoryData.paragraphs[1]을 그대로 해석 (fontSize 6)', tp2.getEffectiveStyleAt(tp2.plainText.indexOf('둘')).fontSize === 6);
}

console.log('\n11. ParagraphStyle 여백·들여쓰기/내어쓰기 (leftIndent + negative firstLineIndent)');
{
  const doc = buildDocument([
    page(1, [{
      type: 'frame', id: 'f1', left: 0, top: 0, width: 2, height: 8,
      children: {
        type: 'text-frame', id: 'p1',
        content: '가나다라마바사아자차카타파하가나다라마바사아자차카타파하가나다라마바사아자차카타파하',
        paragraphStyle: { leftIndent: 8, rightIndent: 4, firstLineIndent: -4 },
      },
    }]),
  ]);
  const pe = doc.findEngineById('p1');
  const col0 = pe.columnContents[0] ?? [];
  check('2줄 이상 래핑됨', col0.length >= 2, `lines=${col0.length}`);
  check('첫 줄 left === 4mm (8 + (-4))', col0[0]?.parts[0]?.left === 4, `left=${col0[0]?.parts[0]?.left}`);
  check('둘째 줄 left === 8mm (leftIndent)', col0[1]?.parts[0]?.left === 8, `left=${col0[1]?.parts[0]?.left}`);
  const colW = pe.columnWidths[0];
  check('둘째 줄 width === colW - 8 - 4', Math.abs((col0[1]?.parts[0]?.width ?? 0) - (colW - 12)) < 1e-6);
}

console.log('\n12. basedOn 타입 격리 · updateStyleResources 재래핑 · 작은 블록 fontSize');
{
  const styles = [
    { name: '기반', type: 'character', textStyle: { fontSize: 7 } },
    { name: '파생문단', basedOn: '기반', textStyle: { fontWeight: 700 } },
    { name: '강조', type: 'character', textStyle: { fontSize: 6 } },
  ];
  const doc = buildDocument([
    page(1, [{
      type: 'frame', id: 'f1', left: 0, top: 0, width: 6, height: 8,
      children: {
        type: 'text-frame', id: 'p1', styleName: '파생문단',
        textStyle: { fontSize: 8 },
        content: ['큰블록\n', '작은블록\n', { content: '문자강조', characterStyleName: '강조' }],
        paragraphs: [{}, { textStyle: { fontSize: 4 } }, { textStyle: { fontSize: 4 } }],
      },
    }]),
  ], styles);
  const pe = doc.findEngineById('p1');
  check('basedOn 타입 격리: 문단 스타일은 동명 문자 스타일 "기반"을 참조하지 않음', pe.effectiveTextStyle.fontSize === 8);
  const col0 = pe.columnContents[0] ?? [];
  check('작은 블록(fontSize 4)의 lineHeight가 프레임 8mm가 아닌 4mm×1.2=4.8mm로 계산', Math.abs((col0[1]?.lineHeight ?? 0) - 4.8) < 1e-6, `lineHeight=${col0[1]?.lineHeight}`);
  check('문자 스타일 6층(fontSize 6)이 블록 5층(fontSize 4)을 이겨 lineHeight 7.2mm로 계산', Math.abs((col0[2]?.lineHeight ?? 0) - 7.2) < 1e-6, `lineHeight=${col0[2]?.lineHeight}`);

  // 정의 변경 시 문자 스타일 재래핑
  doc.data = {
    ...doc.data,
    styles: [
      ...styles.slice(0, 2),
      { name: '강조', type: 'character', textStyle: { fontSize: 8 } },
    ],
  };
  doc.adoptPageEngines(doc.pageEngines);
  doc.layout();
  doc.ensureCommitted();
  const peAfter = doc.findEngineById('p1');
  check('styles 변경 후 문자 스타일 fontSize 8 즉시 반영', peAfter.getEffectiveStyleAt(9).fontSize === 8);
}

console.log('\n13. RunMap characterStyleName & spliceParagraphBlocks');
{
  let rm = inlineToPlain(['ab', { content: 'cd', characterStyleName: '강조', textInlineStyle: { fontWeight: 400 } }, 'ef']).runMap;
  rm = applyCharacterStyleNameToRange(rm, 4, 6, '강조');
  check('characterStyleName 동일하고 style 상이한 인접 런 미병합', rm.length === 3);
  const norm = normalizeRunMap(rm, { fontWeight: 400 });
  check('characterStyleName이 있는 런은 언랩되지 않음 (CS-7)', norm[1]?.characterStyleName === '강조');
  const inlined = plainToInline('abcdef', norm);
  check('plainToInline이 characterStyleName 보존', typeof inlined[1] !== 'string' && inlined[1].characterStyleName === '강조');

  const pAfterEnter = spliceParagraphBlocks([{ styleName: '제목' }, { styleName: '본문' }], '첫줄\n둘째', 1, 0, '\n');
  check('Enter 분할 시 앞 블록 스타일 복제 계승', pAfterEnter?.length === 3 && pAfterEnter[0]?.styleName === '제목' && pAfterEnter[1]?.styleName === '제목');
  const pAfterDel = spliceParagraphBlocks(pAfterEnter, '첫\n줄\n둘째', 1, 1, '');
  check('Backspace \\n 병합 시 앞 블록 스타일 유지', pAfterDel?.length === 2 && pAfterDel[0]?.styleName === '제목' && pAfterDel[1]?.styleName === '본문');
}

console.log('\n14. spaceBefore 컬럼 첫 줄 생략 & spaceAfter 내부 줄 미적용');
{
  const doc = buildDocument([
    page(1, [{
      type: 'frame', id: 'f1', left: 0, top: 0, width: 3, height: 8,
      children: {
        type: 'text-frame', id: 'p1',
        content: '첫블록첫줄첫블록첫줄첫블록첫줄첫블록첫줄\n둘째블록',
        paragraphStyle: { spaceBefore: 3, spaceAfter: 2 },
      },
    }]),
  ]);
  const pe = doc.findEngineById('p1');
  const col0 = pe.columnContents[0] ?? [];
  check('컬럼 첫 줄 spaceBefore 생략 (undefined)', col0[0]?.spaceBefore === undefined);
  check('블록 내부 줄바꿈 첫 줄 뒤에는 spaceAfter 미적용', col0[0]?.endOfBlock !== true && col0[0]?.spaceAfter === undefined);
  const secondBlockLine = col0.find((l) => l.firstOfBlock && l !== col0[0]);
  check('2번째 블록 첫 줄에는 spaceBefore === 3 적용', secondBlockLine?.spaceBefore === 3);
}

console.log(`\n=== Results: ${passed} passed, ${failures.length} failed ===\n`);
if (failures.length > 0) {
  console.log('Failures:');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
