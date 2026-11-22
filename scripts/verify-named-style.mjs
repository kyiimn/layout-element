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
const { PageEngine } = await import('../src/engine/page-engine.ts');
const { DocumentEngine } = await import('../src/engine/document-engine.ts');
const { resolveNamedStyle } = await import('../src/engine/style-resolver.ts');
const { normalizeDocumentData } = await import('../src/types/layout/document.type.ts');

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
    pageStart: 'left',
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

console.log(`\n=== Results: ${passed} passed, ${failures.length} failed ===\n`);
if (failures.length > 0) {
  console.log('Failures:');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
