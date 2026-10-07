/**
 * 스레딩 대용량 스토리 편집 성능 벤치마크 (Node, DOM-free).
 *
 * 시나리오: canvas 렌더 + 스레딩 체인 + story 1/4 지점 타이핑 (사용자 보고 재현).
 * - textContent를 **배열**([plain])로 주입 — 실제 편집 파이프라인
 *   (`plainToInline` 빈 런맵 → `[text]`, run-map.ts:42)과 동일 형태여야
 *   참조 공유 캐시(R-T1 digest / R-T3 파싱 WeakMap)가 작동한다.
 *   문자열 주입은 캐시가 전부 미작동해 `_parseContents` 비용을 과대측정한다
 *   (2026-10-02 세션 측정 왜곡 — docs/PERFORMANCE.md §12.6 원칙 1).
 * - 스토리 스케일 사다리(12.5k/25k/50k)로 초선형 곡선을 재현한다.
 * - B 시나리오: `_computeDecorations` no-op 교체로 장식 패스 얼리-익시트의
 *   절감 상한을 실측한다 (프로토타입 래핑 — 소스 불변).
 *
 * @example
 * ```bash
 * npx tsx scripts/benchmark-thread-edit.mjs
 * ```
 *
 * @file scripts/benchmark-thread-edit.mjs
 */

import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');

const ttfBase64 = readFileSync(resolve(pkgRoot, 'examples/fonts/KMIBMyoungjo.ttf')).toString('base64');

const { FontLoaderEngineImpl } = await import('../src/engine/font-loader-engine.ts');
const { ColorRegistryEngineImpl } = await import('../src/engine/color-registry-engine.ts');
const { PageEngine } = await import('../src/engine/page-engine.ts');
const { DocumentEngine } = await import('../src/engine/document-engine.ts');
const { TextFrameEngine } = await import('../src/engine/text-frame-engine.ts');

const fontLoader = FontLoaderEngineImpl.create();
await fontLoader.init([{ family: 'Myoungjo', base64Data: ttfBase64 }]);
const colorRegistry = ColorRegistryEngineImpl.create();
colorRegistry.init({});

// ── 패스 계측 (benchmark-typing.mjs instrument와 동일 스타일) ──
const passStats = new Map();
const PASS_NAMES = [
  '_layoutColumnsPass', '_computeCharOffsets', '_parseContents',
  '_computeLayoutInputHash', '_applyPrefixCache', '_buildPrefixCache',
  '_computePrefixHash', '_applyLineBreakRules', '_computePerLineHeights',
  '_computeDecorations', 'layoutText', 'relayoutThreads',
];
for (const name of PASS_NAMES) passStats.set(name, { calls: 0, totalMs: 0 });

/**
 * 엔진 클래스의 프로토타입 메서드에 타이밍 래퍼를 설치한다.
 *
 * @param {Function} EngineClass - 계측할 엔진 클래스 (TextFrameEngine / DocumentEngine)
 * @returns {void} 부수 효과 — 프로토타입 메서드가 래핑됨
 * @throws 없음 — 미존재 메서드는 건너뛴다
 */
function instrument(EngineClass) {
  const proto = EngineClass.prototype;
  for (const name of PASS_NAMES) {
    const orig = proto[name];
    if (typeof orig !== 'function') continue;
    proto[name] = function (...args) {
      const t0 = performance.now();
      try {
        return orig.apply(this, args);
      } finally {
        const s = passStats.get(name);
        s.calls++;
        s.totalMs += performance.now() - t0;
      }
    };
  }
}
instrument(TextFrameEngine);
instrument(DocumentEngine);

/**
 * 한글 테스트 스토리를 생성한다 (결정적 — 재현 가능).
 *
 * @param {number} charCount - 목표 글자 수
 * @returns {string} 생성된 스토리
 */
function makeStory(charCount) {
  const sentence = '이번 조치는 관련 시장의 구조를 실질적으로 개선할 것으로 전망된다. 현장 반응도 주목된다. ';
  let out = '';
  while (out.length < charCount) out += sentence + '\n';
  return out.slice(0, charCount);
}

// 프레임 용량 캘리브레이션 (2026-10-02 실측): 6컬럼 × 350mm 프레임, fontSize 4mm,
// lineGap 1.2, KMIBMyoungjo → 프레임당 4,558자. 문서 지오메트리가 바뀌면 재실측할 것.
const FRAME_CAP = 4558;

/**
 * 스레드 체인 문서를 구축한다 (프레임 수 = ceil(story/FRAME_CAP) + 1).
 *
 * @param {string} story - 스토리 전체
 * @returns {{ docEngine: object, textFrames: object[], frameCount: number }} 구축 결과
 * @throws 없음 — PageEngine.create 실패 시 예외 전파
 */
function buildThreadedDoc(story) {
  const frameCount = Math.max(2, Math.ceil(story.length / FRAME_CAP) + 1);
  const pageEngine = PageEngine.create(
    {
      id: 'page', width: 257, height: 370, columns: 6, gap: 3,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    },
    fontLoader, colorRegistry, 3.78,
  );
  const children = [];
  for (let i = 0; i < frameCount; i++) {
    children.push({
      type: 'frame', id: `frame-${i}`, position: 'absolute',
      left: 10, top: i * 360, width: 237, height: 350, zIndex: 1,
      children: {
        id: `para-${i}`, type: 'text-frame',
        content: i === 0 ? story : '',
        column: 6, gap: 3, paragraphStyle: {}, textStyle: {},
      },
    });
  }
  pageEngine.layout(children);
  const docEngine = DocumentEngine.create(
    {
      id: 'doc', stories: [{ id: 't1', textFrameIds: children.map((_, i) => `para-${i}`) }],
      width: 257, height: 370, columns: 6, gap: 3,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    },
    fontLoader, colorRegistry, 3.78,
  );
  docEngine.adoptPageEngines([pageEngine]);
  docEngine.layout();
  const textFrames = children.map((_, i) => pageEngine.findEngineById(`para-${i}`));
  return { docEngine, textFrames, frameCount };
}

/**
 * story 1/4 지점 타이핑 시나리오를 실행하고 패스별 비용을 리포트한다.
 *
 * 실경로 미러: 배열 textContent 주입 + caretHint(절대) + relayoutThreads
 * (DocumentElement._flushThreadRelayout과 동일 경로 — verify-threading.mjs [8c] 계약).
 *
 * @param {string} label - 시나리오 라벨
 * @param {string} story - 스토리 전체
 * @param {number} keystrokes - 키스트로크 수
 * @returns {{ perKeyMs: number, frameCount: number, laidPerKey: number }} 측정 결과
 * @throws 없음 — 계측 래퍼가 예외를 전파하므로 엔진 오류는 상위에서 드러난다
 */
function runScenario(label, story, keystrokes) {
  const { docEngine, textFrames, frameCount } = buildThreadedDoc(story);

  const editOffset = Math.floor(story.length / 4);
  let editFrameIdx = 0;
  for (let i = 0; i < textFrames.length; i++) {
    if (textFrames[i].contentFrom <= editOffset) editFrameIdx = i;
  }
  const editFrame = textFrames[editFrameIdx];

  for (const [, s] of passStats) { s.calls = 0; s.totalMs = 0; }

  let caret = editOffset;
  let laidTotal = 0;
  const t0 = performance.now();
  for (let k = 0; k < keystrokes; k++) {
    const curPlain = editFrame.plainText;
    const nextPlain = curPlain.slice(0, caret) + '가' + curPlain.slice(caret);
    editFrame.textContent = [nextPlain]; // plainToInline(nextPlain, []) === [nextPlain]
    editFrame._dirty = true;
    editFrame.caretHint = caret + 1;
    const results = docEngine.relayoutThreads(new Set([`para-${editFrameIdx}`]));
    for (const r of results) {
      if (!r.skipped) laidTotal += r.textFrames.length;
    }
    caret++;
  }
  const elapsed = performance.now() - t0;

  console.log(`\n══ ${label} ══`);
  console.log(`스토리 ${story.length.toLocaleString()}자 / 프레임 ${frameCount}개 / 편집 프레임 #${editFrameIdx} (contentFrom=${editFrame.contentFrom.toLocaleString()}) / 재배치 ${(laidTotal / keystrokes).toFixed(1)}프레임/키`);
  console.log(`키스트로크당: ${(elapsed / keystrokes).toFixed(2)}ms`);

  const rows = [...passStats.entries()]
    .filter(([, s]) => s.calls > 0)
    .map(([name, s]) => ({ name, calls: s.calls, perKey: s.totalMs / keystrokes }))
    .sort((a, b) => b.perKey - a.perKey);
  console.log('패스                          호출/키    키당 ms');
  for (const r of rows) {
    console.log(
      r.name.padEnd(30)
      + (r.calls / keystrokes).toFixed(1).padStart(7)
      + r.perKey.toFixed(3).padStart(10),
    );
  }
  return { perKeyMs: elapsed / keystrokes, frameCount, laidPerKey: laidTotal / keystrokes };
}

// ═══ 사다리: 스토리 크기별 (실경로 배열 주입) ═══
const K = 20;
const ladder = [
  runScenario('스토리 12.5k (실경로)', makeStory(12500), K),
  runScenario('스토리 25k (실경로)', makeStory(25000), K),
];
const story50k = makeStory(50000);
const base50k = runScenario('스토리 50k — 사용자 시나리오 (실경로)', story50k, K);

// ═══ B. 장식 패스 no-op — 얼리-익시트 절감 상한 ═══
const origDecorations = TextFrameEngine.prototype._computeDecorations;
TextFrameEngine.prototype._computeDecorations = function () { /* no-op: 장식 없는 문단 상한 */ };
const noDeco = runScenario('50k + _computeDecorations no-op (얼리-익시트 상한)', story50k, K);
TextFrameEngine.prototype._computeDecorations = origDecorations;

// ═══ 요약 ═══
console.log('\n══ 스케일링 요약 (실경로 배열 주입) ══');
console.log(`12.5k: ${ladder[0].perKeyMs.toFixed(2)}ms / ${ladder[0].frameCount}프레임`);
console.log(`25k:   ${ladder[1].perKeyMs.toFixed(2)}ms / ${ladder[1].frameCount}프레임 (×${(ladder[1].perKeyMs / ladder[0].perKeyMs).toFixed(2)})`);
console.log(`50k:   ${base50k.perKeyMs.toFixed(2)}ms / ${base50k.frameCount}프레임 (×${(base50k.perKeyMs / ladder[1].perKeyMs).toFixed(2)})`);
console.log('(선형이면 배증마다 2×, 2차면 4×)');
console.log('\n══ 장식 패스 절감 상한 ══');
console.log(`A (기준): ${base50k.perKeyMs.toFixed(2)}ms/키`);
console.log(`B (장식 no-op): ${noDeco.perKeyMs.toFixed(2)}ms/키`);
console.log(`절감 상한: ${(base50k.perKeyMs - noDeco.perKeyMs).toFixed(2)}ms/키 (${(((base50k.perKeyMs - noDeco.perKeyMs) / base50k.perKeyMs) * 100).toFixed(0)}%)`);
console.log(`60fps 예산 16.7ms 대비 기준: ${base50k.perKeyMs < 16.7 ? '이내' : `${(base50k.perKeyMs / 16.7).toFixed(1)}× 초과`}`);
console.log('\n완료. 상세 기록: docs/PERFORMANCE.md §12');