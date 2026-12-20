/**
 * 프레임 표시/숨김(docs/ENGINE.md §16) 엔진 계층 검증.
 *
 * DOM 없이 Node에서 실행되는 계층만 검증한다 — omit-when-true 직렬화,
 * printPostData 제외, 데이터 round-trip, 오버랩 회피 제외, 걸침 스니펫 제외,
 * 스레딩 텍스트 재분배. 화면 제외·이벤트 차단은 브라우저 수동 QA 항목이다.
 *
 * 실행: npx tsx scripts/verify-frame-visibility.mjs
 *
 * @file scripts/verify-frame-visibility.mjs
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

const TEXT = '가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허'.repeat(6);

/**
 * 테스트용 페이지 데이터를 만든다.
 *
 * @param {number} pageNumber - 면 번호
 * @param {Record<string, unknown>[]} children - 프레임 배열
 * @returns {Record<string, unknown>} 페이지 데이터
 * @throws 없음
 */
const page = (pageNumber, children) => ({
  id: `vis-p${pageNumber}`,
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
 * 페이지 데이터로 커밋된 PageEngine을 만든다.
 *
 * @param {Record<string, unknown>} pageData - 페이지 데이터
 * @returns {{ engine: import('../src/engine/page-engine.ts').PageEngine, data: Record<string, unknown> }} 엔진과 추출 데이터
 * @throws 없음
 */
const commitPage = (pageData) => {
  const engine = PageEngine.create(pageData, fontLoader, colorRegistry, 3.78);
  engine.layout(pageData.children ?? []);
  engine.ensureCommitted();
  return { engine, data: engine.extractData };
};

/**
 * 문서 데이터 + 페이지 엔진으로 커밋된 DocumentEngine을 만든다.
 *
 * @param {Record<string, unknown>[]} pages - 페이지 데이터 배열
 * @param {boolean} crossPageSpan - 걸침 기능 플래그
 * @returns {import('../src/engine/document-engine.ts').DocumentEngine} 문서 엔진
 * @throws 없음
 */
const buildDocument = (pages, crossPageSpan = false) => {
  const docData = {
    id: 'vis-doc',
    pages,
    width: 190,
    height: 260,
    columns: 6,
    gap: 3,
    slotMode: 'positional',
    spreadPages: 2,
    paragraphStyle: { lineGap: 1.2 },
    textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    ...(crossPageSpan ? { crossPageSpan: true } : {}),
  };
  const pageEngines = pages.map((p) => {
    const pe = PageEngine.create(p, fontLoader, colorRegistry, 3.78);
    pe.layout(p.children ?? []);
    return pe;
  });
  const docEngine = DocumentEngine.create(docData, fontLoader, colorRegistry, 3.78);
  docEngine.adoptPageEngines(pageEngines);
  docEngine.crossPageSpan = crossPageSpan;
  docEngine.layout();
  docEngine.ensureCommitted();
  return docEngine;
};

/**
 * printPostData 항목의 프레임/콘텐츠 id 집합을 수집한다.
 *
 * @param {import('../src/types/print/index.ts').PrintPostData[]} items - 인쇄 데이터
 * @returns {Set<string>} 등장한 id 집합
 * @throws 없음
 */
const printIds = (items) => {
  const ids = new Set();
  for (const item of items) {
    const id = item?.data?.id;
    if (typeof id === 'string') ids.add(id);
  }
  return ids;
};

console.log('\n=== frame visibility verification ===\n');

console.log('1. omit-when-true 직렬화 (V-2)');
{
  const { data } = commitPage(page(1, [
    { type: 'frame', id: 'plain', left: 0, top: 0, width: 2, height: 5, children: { type: 'text-frame', id: 'plain-text', content: '본문' } },
  ]));
  const serialized = JSON.stringify(data);
  check('표시 프레임은 visible 키를 방출하지 않는다', !serialized.includes('"visible"'));
  check('visible: undefined 키도 방출하지 않는다', !('visible' in (data.children?.[0] ?? {})));
  const roundTripPage = page(1, data.children);
  const first = JSON.stringify(data);
  const second = JSON.stringify(commitPage(roundTripPage).data);
  check('표시 문서 직렬화 왕복이 byte 동일하다', first === second,
    `${first.length} vs ${second.length}`);
}

console.log('\n2. printPostData 제외 (V-3) — 자기 테두리·배경·하위 전체');
{
  const pages = [
    page(1, [
      { type: 'frame', id: 'shown', left: 0, top: 0, width: 2, height: 5, borderTopWidth: 1, backgroundColor: 'K100', children: { type: 'text-frame', id: 'shown-text', content: TEXT } },
      {
        type: 'frame', id: 'hidden', left: 2, top: 0, width: 2, height: 5, borderTopWidth: 1, backgroundColor: 'K100', visible: false,
        children: [
          { type: 'frame', id: 'hidden-inner', left: 0, top: 0, width: 1, height: 2, borderTopWidth: 1, children: { type: 'text-frame', id: 'hidden-text', content: TEXT } },
        ],
      },
    ]),
  ];
  const { engine } = commitPage(pages[0]);
  const ids = printIds(engine.printPostData);
  check('숨김 프레임 자신의 엔트리가 없다', !ids.has('hidden'));
  check('숨김 프레임 중첩 자식 엔트리가 없다', !ids.has('hidden-inner'));
  check('숨김 프레임 내부 텍스트 엔트리가 없다', !ids.has('hidden-text'));
  check('표시 프레임 엔트리는 유지된다', ids.has('shown'));

  const visibleOnly = commitPage(page(1, [pages[0].children[0]])).engine;
  check(
    '표시 프레임 인쇄 항목 수는 숨김 형제와 무관하다',
    visibleOnly.printPostData.length === engine.printPostData.length,
    `${visibleOnly.printPostData.length} vs ${engine.printPostData.length}`,
  );
}

console.log('\n3. 데이터 round-trip (V-1/V-10)');
{
  const pageData = page(1, [
    { type: 'frame', id: 'keep', left: 0, top: 0, width: 2, height: 5, children: { type: 'text-frame', id: 'keep-text', content: TEXT } },
    { type: 'frame', id: 'gone', left: 2, top: 0, width: 2, height: 5, visible: false, children: { type: 'text-frame', id: 'gone-text', content: TEXT } },
  ]);
  const { data } = commitPage(pageData);
  const hiddenFrame = data.children.find((child) => child.id === 'gone');
  check('숨김 상태가 extractData에 보존된다', hiddenFrame?.visible === false);
  check('숨김 프레임이 children에서 제거되지 않는다', data.children.length === 2);

  const reinjected = commitPage({ ...pageData, children: data.children }).data;
  const hiddenAgain = reinjected.children.find((child) => child.id === 'gone');
  check('재주입 후에도 숨김 상태가 유지된다', hiddenAgain?.visible === false);
  check(
    '재주입 구조가 동일하다',
    JSON.stringify(reinjected.children.map((c) => c.id)) === JSON.stringify(data.children.map((c) => c.id)),
  );

  const { engine } = commitPage(pageData);
  const frameEngine = engine.findEngineById('keep');
  frameEngine.visible = false;
  engine.ensureCommitted();
  const extracted = engine.findEngineById('keep');
  check('엔진 setter로 숨기면 계약 값이 false', extracted.visible === false);
  frameEngine.visible = true;
  check('다시 표시하면 visible 키가 소거된다', extracted.data.visible === undefined && extracted.visible === true);
}

console.log('\n4. 오버랩 회피 제외 (V-4/V-8)');
{
  const pageData = page(1, [
    { type: 'frame', id: 'text-box', left: 0, top: 0, width: 6, height: 8, zIndex: 0, children: { type: 'text-frame', id: 'body-text', content: TEXT } },
    {
      type: 'frame', id: 'image-box', left: 1, top: 1, width: 2, height: 2, zIndex: 10,
      children: { type: 'image', id: 'img', url: '', objectFit: 'fill', textWrapMode: 'frame', originalWidth: 100, originalHeight: 100, x: 0, y: 0, width: 20, height: 20 },
    },
  ]);
  const { engine } = commitPage(pageData);
  const textFrameEngine = engine.findEngineById('text-box');
  const overlayBefore = textFrameEngine.overlayElements.map((e) => e.data.id);
  check('표시 이미지 프레임은 회피 대상에 포함된다', overlayBefore.includes('image-box'));

  const hiddenPage = page(1, [
    pageData.children[0],
    { ...pageData.children[1], visible: false },
  ]);
  const hiddenEngine = commitPage(hiddenPage).engine;
  const overlayAfter = hiddenEngine.findEngineById('text-box').overlayElements.map((e) => e.data.id);
  check('숨김 이미지 프레임은 회피 대상에서 제외된다', !overlayAfter.includes('image-box'));
}

console.log('\n5. 걸침 스니펫 제외 (V-3·V-4)');
{
  const spanFrame = {
    type: 'frame', id: 'span', position: 'absolute', left: 40, top: 20, width: 300, height: 60, zIndex: 0,
    crossPage: { direction: 'next', destCount: 1, destWidthMm: 60 },
    children: { type: 'text-frame', id: 'span-text', content: TEXT },
  };
  const docShown = buildDocument([page(1, [spanFrame]), page(2, [])], true);
  check('표시 걸침 프레임은 스니펫 1건', docShown.crossPagePrintSnippets.length === 1);

  const docHidden = buildDocument([page(1, [{ ...spanFrame, visible: false }]), page(2, [])], true);
  check('숨김 걸침 프레임은 스니펫 0건', docHidden.crossPagePrintSnippets.length === 0);
}

console.log('\n6. 스레딩 텍스트 재분배 (V-9) — 숨김 프레임은 소비하지 않는다');
{
  const chainPage = (hiddenMid) => page(1, [
    { type: 'frame', id: 'f1', left: 0, top: 0, width: 2, height: 4, children: { type: 'text-frame', id: 'p1', content: TEXT } },
    { type: 'frame', id: 'f2', left: 0, top: 4, width: 2, height: 4, ...(hiddenMid ? { visible: false } : {}), children: { type: 'text-frame', id: 'p2', content: TEXT } },
    { type: 'frame', id: 'f3', left: 0, top: 8, width: 2, height: 4, children: { type: 'text-frame', id: 'p3', content: TEXT } },
  ]);
  const toDocument = (hiddenMid) => {
    const pageData = chainPage(hiddenMid);
    const docData = {
      id: 'thread-doc',
      pages: [pageData],
      stories: [{ id: 'story-1', textFrameIds: ['p1', 'p2', 'p3'], content: TEXT }],
      width: 190, height: 260, columns: 6, gap: 3,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    };
    const pe = PageEngine.create(pageData, fontLoader, colorRegistry, 3.78);
    pe.layout(pageData.children ?? []);
    const docEngine = DocumentEngine.create(docData, fontLoader, colorRegistry, 3.78);
    docEngine.adoptPageEngines([pe]);
    docEngine.layout();
    docEngine.ensureCommitted();
    return { docEngine, pe };
  };

  const placedChars = (engine) => {
    let total = 0;
    for (const column of engine.columnContents) {
      for (const line of column) {
        for (const part of line.parts) total += part.content.length;
      }
    }
    return total;
  };

  const shown = toDocument(false);
  const shownTotal = ['p1', 'p2', 'p3']
    .map((id) => placedChars(shown.pe.findEngineById(id)))
    .reduce((sum, value) => sum + value, 0);

  const hidden = toDocument(true);
  const hiddenMid = hidden.pe.findEngineById('p2');
  check('숨김 mid 프레임은 0자를 배치한다', placedChars(hiddenMid) === 0, `placed=${placedChars(hiddenMid)}`);
  check(
    '숨김 mid 프레임 tail이 시작점(소비 0)에 고정된다',
    hiddenMid.overflowContentFrom === hiddenMid.contentFrom,
    `tail=${hiddenMid.overflowContentFrom}, from=${hiddenMid.contentFrom}`,
  );
  const hiddenTotal = ['p1', 'p2', 'p3']
    .map((id) => placedChars(hidden.pe.findEngineById(id)))
    .reduce((sum, value) => sum + value, 0);
  check('숨김 토글 후 총 배치 글자 수가 보존된다', hiddenTotal === shownTotal, `${hiddenTotal} vs ${shownTotal}`);
  check(
    '숨김 프레임은 printPostData에 등장하지 않는다',
    !printIds(hidden.pe.printPostData).has('p2'),
  );
}

console.log('\n7. 복제(Alt+드래그) 숨김 보존 (V-12)');
{
  const { cloneFrameDataWithNewIds } = await import('../src/utils/clone-layout-data.ts');
  const original = {
    type: 'frame', id: 'orig', left: 0, top: 0, width: 2, height: 5, visible: false,
    children: [
      { type: 'frame', id: 'orig-child', left: 0, top: 0, width: 1, height: 1, visible: false },
    ],
  };
  const clone = cloneFrameDataWithNewIds(original);
  check('복제본이 숨김 상태를 유지한다', clone.visible === false);
  check('복제본 자손도 숨김 상태를 유지한다', clone.children[0].visible === false);
  check(
    '복제본 id는 재발급된다',
    clone.id !== original.id && clone.children[0].id !== original.children[0].id,
    `${clone.id}/${clone.children[0].id}`,
  );
}

console.log('\n8. print 제외 — 이미지·표 셀 내부 (V-2)');
{
  const imagePage = page(1, [
    { type: 'frame', id: 'img-frame', left: 0, top: 0, width: 2, height: 6, children: {
      type: 'image', id: 'img-1', url: '', objectFit: 'fill', textWrapMode: 'none', originalWidth: 100, originalHeight: 100, x: 0, y: 0, width: 20, height: 20,
    } },
  ]);
  const shownIds = printIds(commitPage(imagePage).engine.printPostData);
  check('표시 이미지 프레임 print 엔트리 존재', shownIds.has('img-1'), [...shownIds].join(','));
  const hiddenImagePage = page(1, [
    { ...imagePage.children[0], visible: false },
  ]);
  const hiddenIds = printIds(commitPage(hiddenImagePage).engine.printPostData);
  check('숨김 이미지 프레임 print 엔트리 없음', !hiddenIds.has('img-1') && !hiddenIds.has('img-frame'));

  const tablePage = page(1, [{
    type: 'frame', id: 'table-frame', left: 0, top: 0, width: 4, height: 10,
    children: {
      type: 'table', id: 'tbl', colWidths: [40, 40],
      children: [{
        type: 'tr', height: 5,
        children: [{
          type: 'td',
          children: [{ type: 'frame', id: 'cell-frame', left: 0, top: 0, width: 1, height: 1,
            children: { type: 'text-frame', id: 'cell-text', content: TEXT } }],
        }],
      }],
    },
  }]);
  const tableShown = commitPage(tablePage).engine.printPostData;
  check('표 셀 내부 텍스트 print 엔트리 존재', printIds(tableShown).has('cell-text'));
  const hiddenCellPage = page(1, [{
    ...tablePage.children[0],
    children: {
      ...tablePage.children[0].children,
      children: [{
        ...tablePage.children[0].children.children[0],
        children: [{
          ...tablePage.children[0].children.children[0].children[0],
          children: [{
            ...tablePage.children[0].children.children[0].children[0].children[0],
            visible: false,
          }],
        }],
      }],
    },
  }]);
  const tableHidden = commitPage(hiddenCellPage).engine.printPostData;
  check('숨김 셀 내부 프레임 print 엔트리 없음',
    !printIds(tableHidden).has('cell-text') && !printIds(tableHidden).has('cell-frame'));
  check('표 껍데기(셀 엔트리)는 유지된다', tableHidden.length > 0,
    `${tableShown.length} → ${tableHidden.length}`);
}

console.log('\n9. 면 걸침 foreign overlay 제외 (V-4·§8.2)');
{
  const spanFrame = (hidden) => ({
    type: 'frame', id: 'span-f', position: 'absolute', left: 40, top: 20, width: 300, height: 60, zIndex: 5,
    crossPage: { direction: 'next', destCount: 1, destWidthMm: 60 },
    ...(hidden ? { visible: false } : {}),
    children: { type: 'text-frame', id: 'span-body', content: TEXT },
  });
  const targetPage = () => page(2, [{
    type: 'frame', id: 'pg2-frame', position: 'absolute', left: 0, top: 20, width: 100, height: 60, zIndex: 0,
    children: { type: 'text-frame', id: 'pg2-body', content: TEXT },
  }]);
  const firstLineChars = (engine) => {
    const firstLine = engine.columnContents[0]?.[0];
    if (!firstLine) return 0;
    return firstLine.parts.reduce((sum, part) => sum + part.content.length, 0);
  };
  const measure = (hidden) => {
    const docEngine = buildDocument([page(1, [spanFrame(hidden)]), targetPage()], true);
    const page2 = docEngine.pageEngines[1];
    const body = page2.findEngineById('pg2-body');
    return {
      overlays: body.data.overlayEngines?.length ?? 0,
      firstLineChars: firstLineChars(body),
      snippets: docEngine.crossPagePrintSnippets.length,
    };
  };
  const shown = measure(false);
  const hidden = measure(true);
  check('표시 걸침 프레임은 상대 면 오버레이에 포함된다', shown.overlays > 0, String(shown.overlays));
  check('숨김 걸침 프레임은 상대 면 오버레이에서 제외된다', hidden.overlays === 0, String(hidden.overlays));
  check('숨김 시 상대 면 첫 라인 글자 수가 증가한다(워프 갭 회수)',
    hidden.firstLineChars > shown.firstLineChars,
    `chars ${shown.firstLineChars} → ${hidden.firstLineChars}`);
  check('숨김 걸침은 인쇄 스니펫 0건', hidden.snippets === 0);
}

console.log(`\n=== ${passed} passed, ${failures.length} failed ===\n`);
if (failures.length > 0) {
  console.error('FAILED:', failures.join(' | '));
  process.exit(1);
}
