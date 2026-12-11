/**
 * 각주 본문 타이핑 비용 벤치마크 (Node, DOM-free) — NOTE_EDITING_SHARED_MECHANISM
 * 구현 계획 §9.6 성능 수용(문서 규모 독립성)의 실측 장치.
 *
 * 측정 대상: `DocumentEngine.updateFootnoteBody` 1회(키 입력 1당)의 동기 비용.
 * 계획의 목표 동작은 "키 입력당 비용 = 소유 체인만"이다 — 무관 스토리·무관 페이지를
 * 늘려 입력당 비용이 유의미하게 늘지 않음(문서 규모 독립성)을 시나리오 (b)·(c)로
 * 판정하고, 이월 체인은 (d)로 소유 체인 크기에 비례함을 실측한다.
 *
 * 시나리오:
 *  (a) 단일 페이지 — 기준선
 *  (b) 다중 페이지·다중 스토리(무관 7 스토리) — (a) 대비 유의미한 증가 없음
 *  (c) (b)를 4배(페이지 4배) — (b) 대비 유의미한 증가 없음
 *  (d) 이월 체인(프레임 2·4) — 체인 크기 비례(계획 §12 리스크 허용), 문서 규모와 무관
 *
 * 판정: (b)평균 ≤ (a)평균 × 1.5, (c)평균 ≤ (b)평균 × 1.5, (d2)/체인 2 ≤ (d4)/체인 4 × 10
 * 판정 오차는 warm-up·GC 노이즈를 고려한 관용값(1.5×)이다 — 비정렬 노이즈가
 * 판정을 좌우하면 반복 실행에서 p50(p95 아님)을 비교한다.
 *
 * 실행: npx tsx scripts/benchmark-note-typing.mjs
 *
 * @file scripts/benchmark-note-typing.mjs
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

const fontLoader = FontLoaderEngineImpl.create();
await fontLoader.init([{ family: 'Myoungjo', base64Data: ttfBase64 }]);
const colorRegistry = ColorRegistryEngineImpl.create();

const KEYSTROKES = 24;
const WARMUP = 8;
const LETTER = '가나다라마바사아자차';

const pageOf = (pageId, pageNumber, storyRefs, chainTf) => ({
  id: pageId,
  pageNumber,
  width: 100,
  height: 100,
  columns: 1,
  gap: 0,
  paragraphStyle: { lineGap: 1.4 },
  textStyle: { fontFamily: 'Myoungjo', fontSize: 4 },
  children: [
    {
      type: 'frame',
      id: `f-${pageId}`,
      position: 'absolute',
      left: 10,
      top: 10,
      width: 80,
      height: 60,
      children: chainTf ?? {
        type: 'text-frame',
        id: `tf-${pageId}`,
        ...(storyRefs === undefined
          ? {}
          : { content: undefined, storyId: undefined }),
      },
    },
  ],
});

const storyOf = (storyId, tfIds, tailRefId) => ({
  id: storyId,
  textFrameIds: tfIds,
  content: [`본문 ${storyId} `, { content: '1', footnoteId: tailRefId }],
});

/**
 * 문서 구축 — 각 스토리는 자기 페이지의 textFrame 하나를 소유하고 본문 끝에
 * `tailRefId` 노트 참조 토큰을 가진다. `ownerTfCount === 2`면 첫 스토리만
 * 체인(tf 2개)으로 만들어 이월 시나리오를 구성한다.
 */
const buildDoc = ({ pages, chainFrames }) => {
  const pageList = [];
  const stories = [];
  const footnotes = [
    { id: 'fn-owned', content: '각주 본문 ' },
  ];
  for (let i = 0; i < pages; i++) {
    const pageId = `p${i + 1}`;
    if (i === 0 && chainFrames > 1) {
      const tfIds = [`tf-${pageId}-h`, `tf-${pageId}-t`];
      stories.push(storyOf('story-owned', tfIds, 'fn-owned'));
      const headTf = { type: 'text-frame', id: 'tf-0-h', content: undefined };
      const tailTf = { type: 'text-frame', id: 'tf-0-t', content: undefined };
      pageList.push({
        id: pageId,
        pageNumber: i + 1,
        width: 100,
        height: 100,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1.4 },
        textStyle: { fontFamily: 'Myoungjo', fontSize: 4 },
        children: [
          {
            type: 'frame',
            id: 'f-0-h',
            position: 'absolute',
            left: 10,
            top: 10,
            width: 40,
            height: 60,
            children: headTf,
          },
          {
            type: 'frame',
            id: 'f-0-t',
            position: 'absolute',
            left: 55,
            top: 10,
            width: 40,
            height: 60,
            children: tailTf,
          },
        ],
      });
      continue;
    }
    const tailRefId = i === 0 ? 'fn-owned' : `fn-filler-${i}`;
    footnotes.push({ id: `fn-filler-${i}`, content: ` filler ${i}` });
    stories.push(storyOf(`story-${i}`, [`tf-${pageId}`], tailRefId));
    pageList.push({
      id: pageId,
      pageNumber: i + 1,
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.4 },
      textStyle: { fontFamily: 'Myoungjo', fontSize: 4 },
      children: [
        {
          type: 'frame',
          id: `f-${pageId}`,
          position: 'absolute',
          left: 10,
          top: 10,
          width: 80,
          height: 60,
          children: { type: 'text-frame', id: `tf-${pageId}`, content: undefined },
        },
      ],
    });
  }
  return {
    id: 'doc-benchmark-note-typing',
    width: 100,
    height: 100,
    columns: 1,
    gap: 0,
    paragraphStyle: { lineGap: 1.4 },
    textStyle: { fontFamily: 'Myoungjo', fontSize: 4 },
    footnotes,
    stories,
    pages: pageList,
  };
};

const layoutDoc = (doc) => {
  const t0 = performance.now();
  const docEngine = DocumentEngine.create(doc, fontLoader, colorRegistry, 96 / 25.4);
  const pageEngines = (doc.pages ?? []).map((p) => {
    const pe = PageEngine.create(p, fontLoader, colorRegistry);
    pe.layout(p.children);
    return pe;
  });
  docEngine.adoptPageEngines(pageEngines);
  docEngine.layout();
  return { docEngine, buildMs: performance.now() - t0 };
};

const measureTyping = (docEngine, footnoteId) => {
  const sample = (n) => {
    const times = [];
    for (let i = 0; i < n; i++) {
      const body = `각주 본문 ${LETTER.slice(0, (i % LETTER.length) + 1)}`;
      const t0 = performance.now();
      const ok = docEngine.updateFootnoteBody(footnoteId, body);
      times.push(performance.now() - t0);
      if (!ok) throw new Error(`updateFootnoteBody failed for ${footnoteId}`);
    }
    return times;
  };
  sample(WARMUP);
  return sample(KEYSTROKES);
};

const stats = (times) => {
  const sorted = [...times].sort((a, b) => a - b);
  const p = (q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
  return {
    avg: times.reduce((a, b) => a + b, 0) / times.length,
    p50: p(0.5),
    p95: p(0.95),
  };
};

const fmt = (s) => `avg ${s.avg.toFixed(3)}ms · p50 ${s.p50.toFixed(3)}ms · p95 ${s.p95.toFixed(3)}ms`;

const scenarios = [
  { key: 'a', label: '(a) 단일 페이지', pages: 1, chainFrames: 1 },
  { key: 'b', label: '(b) 8페이지·스토리(무관 7)', pages: 8, chainFrames: 1 },
  { key: 'c', label: '(c) (b) 4배(32페이지)', pages: 32, chainFrames: 1 },
  { key: 'd2', label: '(d) 이월 체인 프레임 2', pages: 8, chainFrames: 2 },
  { key: 'd4', label: '(d) 이월 체인 프레임 4', pages: 8, chainFrames: 4 },
];

const results = new Map();
for (const scenario of scenarios) {
  const doc = buildDoc({ pages: scenario.pages, chainFrames: scenario.chainFrames });
  const { docEngine, buildMs } = layoutDoc(doc);
  const times = measureTyping(docEngine, 'fn-owned');
  results.set(scenario.key, stats(times));
  console.log(`${scenario.label}: ${fmt(results.get(scenario.key))} (구축 ${buildMs.toFixed(0)}ms)`);
}

console.log('---');
const a = results.get('a');
const b = results.get('b');
const c = results.get('c');
const d2 = results.get('d2');
const d4 = results.get('d4');

let failCount = 0;
const judge = (name, cond, detail) => {
  if (cond) console.log(`  PASS ${name} ${detail}`);
  else { failCount++; console.log(`  FAIL ${name} ${detail}`); }
};

judge('(b) 문서 규모 독립성 — (a) 대비 ×1.5 이내', b.p50 <= a.p50 * 1.5, `p50 ${a.p50.toFixed(3)} → ${b.p50.toFixed(3)}ms`);
judge('(c) 4배 페이지 — (b) 대비 ×1.5 이내', c.p50 <= b.p50 * 1.5, `p50 ${b.p50.toFixed(3)} → ${c.p50.toFixed(3)}ms`);
judge('(d) 체인 4 = 체인 2 비례 ×10 이내', d4.p50 <= d2.p50 * 10, `p50 ${d2.p50.toFixed(3)} → ${d4.p50.toFixed(3)}ms`);

if (failCount > 0) process.exit(1);
console.log(`PASS benchmark-note-typing: 문서 규모 독립성 실측 완료`);
