/**
 * 다중 면 걸침 **복합 단** 주입 정합성 검증 (Node, DOM-free) — P2.
 *
 * `docs/CROSS_PAGE_FRAME.md` §4.4 계약을 검증한다:
 * - 해석 패스 주입(`setCrossPageColumns`) 후 텍스트가 스팬 전폭(4단)으로 배치된다.
 * - 재구축 경로(`FrameEngine._buildTextFrameEngine`)가 복합 단을 보존한다.
 * - 타이핑(prefix 캐시 경로) 후에도 복합 단·컬럼 수가 유지된다.
 * - `extractData`는 선언 column/gap(없음)을 반환한다 — 복합 단은 파생값(§3.2).
 * - 소거 시 선언 단(2단)으로 복귀한다.
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-cross-page-composite.mjs
 * ```
 *
 * @file scripts/verify-cross-page-composite.mjs
 */

import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, "..");

const ttfBase64 = readFileSync(resolve(pkgRoot, "examples/fonts/KMIBMyoungjo.ttf")).toString("base64");

const { FontLoaderEngineImpl } = await import("../src/engine/font-loader-engine.ts");
const { ColorRegistryEngineImpl } = await import("../src/engine/color-registry-engine.ts");
const { PageEngine } = await import("../src/engine/page-engine.ts");
const { DocumentEngine } = await import("../src/engine/document-engine.ts");

const fontLoader = FontLoaderEngineImpl.create();
await fontLoader.init([{ family: "Myoungjo", base64Data: ttfBase64 }]);
const colorRegistry = ColorRegistryEngineImpl.create();
colorRegistry.init({});

let passed = 0;
let failed = 0;
const failures = [];

/**
 * 검증 assertion.
 *
 * @param {string} name - 검증 항목 이름
 * @param {boolean} ok - 통과 여부
 * @param {string} [detail=''] - 실패 시 상세
 * @returns {void}
 */
function check(name, ok, detail = "") {
  if (ok) {
    passed++;
    console.log(`PASS  ${name}`);
  } else {
    failed++;
    failures.push(name);
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const EPS = 0.001;
const near = (a, b) => Math.abs(a - b) <= EPS;

/**
 * PageData를 만든다.
 *
 * @param {number} number - pageNumber
 * @returns {object} PageData
 */
function page(number) {
  return {
    id: `page-${number}`,
    pageNumber: number,
    width: 257,
    height: 370,
    paddingTop: 10,
    paddingRight: 10,
    paddingBottom: 10,
    paddingLeft: 10,
    columns: 6,
    gap: 3,
    paragraphStyle: { lineGap: 1.2 },
    textStyle: { fontSize: 4, fontFamily: "Myoungjo" },
    children: [],
  };
}

/**
 * 문서 데이터를 만든다.
 *
 * @param {object[]} pages - PageData 배열
 * @returns {object} DocumentData
 */
function doc(pages) {
  return {
    id: "doc",
    width: 257,
    height: 370,
    columns: 6,
    gap: 3,
    pageStart: "left",
    spreadPages: 2,
    paragraphStyle: { lineGap: 1.2 },
    textStyle: { fontSize: 4, fontFamily: "Myoungjo" },
    pages,
  };
}

/**
 * 걸침 텍스트 프레임을 만든다.
 *
 * @param {string} content - 텍스트 콘텐츠
 * @returns {object} FrameData
 */
function spanFrame(content) {
  return {
    type: "frame",
    id: "span-frame",
    position: "static",
    left: 4,
    top: 0,
    width: 2,
    height: 20,
    zIndex: 0,
    crossPage: { direction: "next", destCount: 1, destWidth: 2 },
    children: {
      type: "text-frame",
      id: "span-text",
      content,
      paragraphStyle: {},
      textStyle: {},
    },
  };
}

/**
 * 2면 문서와 걸침 텍스트 엔진을 구축한다.
 *
 * @param {string} content - 텍스트 콘텐츠
 * @returns {{docEngine: object, frameEngine: object, textEngine: object}}
 */
function build(content) {
  const pages = [page(1), page(2)];
  const pageEngines = pages.map((p) => PageEngine.create(p, fontLoader, colorRegistry, 3.78));
  pageEngines[0].layout([spanFrame(content)]);
  pageEngines[1].layout([]);

  const docEngine = DocumentEngine.create(doc(pages), fontLoader, colorRegistry, 3.78);
  docEngine.adoptPageEngines(pageEngines);
  docEngine.layout();

  const frameEngine = pageEngines[0].childFrameEngines[0];
  const textEngine = frameEngine.contentElement;
  return { docEngine, frameEngine, textEngine };
}

/**
 * 컬럼별 배치 글자 수를 센다.
 *
 * @param {object} engine - TextFrameEngine
 * @returns {number[]} 컬럼별 글자 수
 */
function columnCharCounts(engine) {
  return engine.columnContents.map((column) =>
    column.reduce((sum, line) => sum + line.parts.reduce((s, part) => s + part.content.length, 0), 0),
  );
}

const CONTENT = "가나다라마바사아자차카타파하".repeat(80);
const { frameEngine, textEngine } = build(CONTENT);

// ═══ 1. 복합 단 주입 ═══
console.log("\n[1] 해석 패스 — 복합 단 주입");
check("frame.crossPageSpan.composite 존재", frameEngine.crossPageSpan?.composite !== undefined);
check("composite widths 4개", frameEngine.crossPageSpan?.composite?.widths.length === 4, String(frameEngine.crossPageSpan?.composite?.widths.length));
check("textEngine.columnWidths 4개", textEngine.columnWidths.length === 4, String(textEngine.columnWidths.length));
check("columnWidths = [37,37,37,37]", textEngine.columnWidths.every((w) => near(w, 37)), JSON.stringify(textEngine.columnWidths));
check("gaps = [3,20,3]", JSON.stringify(textEngine.gaps) === "[3,20,3]", JSON.stringify(textEngine.gaps));
check("거터 20mm가 2번째 갭", near(textEngine.gaps[1], 20), String(textEngine.gaps[1]));

// ═══ 2. 스팬 전폭 배치 ═══
console.log("\n[2] 텍스트가 스팬 전폭(4단)으로 배치");
const counts = columnCharCounts(textEngine);
check("columnContents 4개", textEngine.columnContents.length === 4, String(textEngine.columnContents.length));
check("컬럼 0에 텍스트", counts[0] > 0, JSON.stringify(counts));
check("컬럼 1에 텍스트", counts[1] > 0, JSON.stringify(counts));
check("컬럼 2에 텍스트 (거터 건너뜀)", counts[2] > 0, JSON.stringify(counts));
check("전체 배치 글자 수 > 2단 용량", counts.reduce((a, b) => a + b, 0) > 200, JSON.stringify(counts));

// ═══ 3. extractData 선언값 계약 ═══
console.log("\n[3] extractData — 선언 column/gap 반환 (§3.2)");
const declared = textEngine.extractData;
check("extractData.column = undefined (선언 없음)", declared.column === undefined, JSON.stringify(declared.column));
check("extractData.gap = undefined", declared.gap === undefined, JSON.stringify(declared.gap));
check("frame.extractData.crossPage 보존", JSON.stringify(frameEngine.extractData.crossPage) === JSON.stringify({ direction: "next", destCount: 1, destWidth: 2 }));

// ═══ 4. 타이핑 후 복합 단 유지 ═══
console.log("\n[4] 타이핑 — prefix 캐시 경로에서 복합 단 유지");
textEngine.textContent = CONTENT + "추가텍스트입니다";
textEngine.layoutText();
check("타이핑 후 columnWidths 4개", textEngine.columnWidths.length === 4, String(textEngine.columnWidths.length));
check("타이핑 후 gaps 유지", JSON.stringify(textEngine.gaps) === "[3,20,3]", JSON.stringify(textEngine.gaps));
check("추가 텍스트가 plainText에 존재", textEngine.plainText.endsWith("추가텍스트입니다"));
check("타이핑 후 배치 글자 수 증가 없음(용량 초과)", columnCharCounts(textEngine).reduce((a, b) => a + b, 0) >= 200);

// ═══ 5. 재구축 경로 — PageEngine.layout() 후에도 복합 단 보존 ═══
console.log("\n[5] 재구축 경로 — FrameEngine._buildTextFrameEngine");
textEngine.textContent = CONTENT;
textEngine.layoutText();
const pageEngine = frameEngine.parent;
pageEngine.layout();
const rebuilt = pageEngine.childFrameEngines[0].contentElement;
check("재구축 후 columnWidths 4개", rebuilt.columnWidths.length === 4, String(rebuilt.columnWidths.length));
check("재구축 후 gaps = [3,20,3]", JSON.stringify(rebuilt.gaps) === "[3,20,3]", JSON.stringify(rebuilt.gaps));

// ═══ 6. 소거 — 선언 단으로 복귀 ═══
console.log("\n[6] 소거 — 선언 단(2단) 복귀");
const beforeClear = rebuilt.columnWidths.length;
const cleared = rebuilt.clearCrossPageColumns();
rebuilt.layoutText();
check("clearCrossPageColumns true", cleared === true);
check("clear 후 columnWidths 2개", rebuilt.columnWidths.length === 2, `${beforeClear} → ${rebuilt.columnWidths.length}`);
check("clear 후 gaps = [3]", JSON.stringify(rebuilt.gaps) === "[3]", JSON.stringify(rebuilt.gaps));
check("이미 없으면 false", rebuilt.clearCrossPageColumns() === false);

// ═══ 7. absolute 복합 단 — 세그먼트별 선언 단 스케일 ═══
console.log("\n[7] absolute — 세그먼트별 선언 단 모델");
{
  const pages = [page(1), page(2)];
  const absoluteFrame = {
    type: "frame",
    id: "abs-frame",
    position: "absolute",
    left: 197,
    top: 10,
    width: 40,
    height: 30,
    zIndex: 0,
    crossPage: { direction: "next", destCount: 1, destWidthMm: 40 },
    children: {
      type: "text-frame",
      id: "abs-text",
      content: CONTENT,
      column: 2,
      gap: 3,
      paragraphStyle: {},
      textStyle: {},
    },
  };
  const pageEngines = pages.map((p) => PageEngine.create(p, fontLoader, colorRegistry, 3.78));
  pageEngines[0].layout([absoluteFrame]);
  pageEngines[1].layout([]);
  const docEngine = DocumentEngine.create(doc(pages), fontLoader, colorRegistry, 3.78);
  docEngine.adoptPageEngines(pageEngines);
  docEngine.layout();

  const frameEngine = pageEngines[0].childFrameEngines[0];
  const textEngine = frameEngine.contentElement;

  check("absolute composite 존재", frameEngine.crossPageSpan?.composite !== undefined);
  check("absolute columnWidths 4개 (2+2)", textEngine.columnWidths.length === 4, String(textEngine.columnWidths.length));
  check("absolute 단폭 = (40−3)/2 = 18.5", textEngine.columnWidths.every((w) => near(w, 18.5)), JSON.stringify(textEngine.columnWidths));
  check("absolute gaps = [3,20,3]", JSON.stringify(textEngine.gaps) === "[3,20,3]", JSON.stringify(textEngine.gaps));
  check("absolute columnContents 4개", textEngine.columnContents.length === 4);
  check(
    "absolute extractData.column = 2 (선언값)",
    textEngine.extractData.column === 2,
    JSON.stringify(textEngine.extractData.column),
  );
  check(
    "absolute extractData.gap = 3 (선언값)",
    textEngine.extractData.gap === 3,
    JSON.stringify(textEngine.extractData.gap),
  );
  check("absolute 텍스트가 끝 면 단까지 배치", columnCharCounts(textEngine)[3] > 0, JSON.stringify(columnCharCounts(textEngine)));
}

console.log(`\n${failed === 0 ? "ALL PASS" : "FAILURES"}  — ${passed} passed, ${failed} failed`);
if (failed > 0) console.log(failures.map((f) => ` - ${f}`).join("\n"));
process.exit(failed === 0 ? 0 : 1);
