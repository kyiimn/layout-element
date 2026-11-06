/**
 * 다중 면 걸침 **오버랩 통합 쌍** 검증 (Node, DOM-free) — P5.
 *
 * `docs/CROSS_PAGE_FRAME.md` §7 계약을 검증한다:
 * - 정방향: 로컬 텍스트 T가 걸침 프레임 U(높은 z)를 회피한다.
 * - 역방향: 걸침 텍스트 T(소유 p1)가 다른 면 로컬 프레임 U(높은 z)를 회피한다.
 * - 스팬×스팬: 다른 소유 면의 두 걸침 프레임이 교차할 때 높은 z를 회피한다.
 * - 이미지 contour: 합성 소스 contentElement가 병진된 `TransientImageOverlay`다.
 * - 같은 소유 면 쌍은 외래 주입에서 제외(형제 기계 위임).
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-cross-page-overlap-node.mjs
 * ```
 *
 * @file scripts/verify-cross-page-overlap-node.mjs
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
const { TransientOverlay, TransientImageOverlay } = await import("../src/engine/transient-overlay.ts");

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

/**
 * PageData를 만든다.
 *
 * @param {number} number - pageNumber
 * @param {number} columns - 컬럼 수
 * @param {object[]} children - 프레임 데이터
 * @returns {object} PageData
 */
function page(number, columns, children) {
  return {
    id: `page-${number}`,
    pageNumber: number,
    width: 150,
    height: 180,
    paddingTop: 0,
    paddingRight: 0,
    paddingBottom: 0,
    paddingLeft: 0,
    columns,
    gap: 4,
    paragraphStyle: { lineGap: 1.2 },
    textStyle: { fontSize: 4, fontFamily: "Myoungjo" },
    children,
  };
}

/**
 * 문서를 구축하고 레이아웃한다.
 *
 * @param {object[]} pages - PageData 배열
 * @param {object} [docOptions] - 문서 옵션
 * @returns {{docEngine: object, pageEngines: object[]}}
 */
function build(pages, docOptions = {}) {
  const pageEngines = pages.map((p) => PageEngine.create(p, fontLoader, colorRegistry, 3.78));
  for (let i = 0; i < pageEngines.length; i++) pageEngines[i].layout(pages[i].children ?? []);
  const docEngine = DocumentEngine.create(
    {
      id: "doc",
      width: 150,
      height: 180,
      columns: 5,
      gap: 4,
      pageStart: "left",
      spreadPages: pages.length,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontSize: 4, fontFamily: "Myoungjo" },
      pages,
      ...docOptions,
    },
    fontLoader,
    colorRegistry,
    3.78,
  );
  docEngine.adoptPageEngines(pageEngines);
  docEngine.layout();
  return { docEngine, pageEngines };
}

/**
 * 프레임 데이터를 만든다.
 *
 * @param {object} o - 옵션
 * @returns {object} FrameData
 */
function frame(o) {
  const { id, left, top = 0, width, height = 10, zIndex = 0, crossPage, children } = o;
  return {
    type: "frame",
    id,
    position: "static",
    left,
    top,
    width,
    height,
    zIndex,
    ...(crossPage ? { crossPage } : {}),
    ...(children ? { children } : {}),
  };
}

/**
 * 텍스트 프레임 데이터.
 *
 * @param {string} id - id
 * @param {string} content - 내용
 * @returns {object} TextFrameData
 */
function text(id, content) {
  return { type: "text-frame", id, content };
}

const LONG = "가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허".repeat(60);

// ═══ 1. 정방향 — 로컬 텍스트 T ← 걸침 프레임 U ═══
console.log("\n[1] 정방향 — 로컬 텍스트가 걸침 프레임 회피");
{
  const pages = [
    page(1, 5, [
      frame({ id: "span-src", left: 3, top: 0, width: 2, height: 10, zIndex: 2,
        crossPage: { direction: "next", destCount: 1, destWidth: 2 } }),
    ]),
    page(2, 5, [
      frame({ id: "consumer-local", left: 0, top: 0, width: 2, height: 10, zIndex: 0,
        children: text("tf-local", LONG) }),
    ]),
  ];
  const { pageEngines } = build(pages);
  const textEngine = pageEngines[1].findEngineById("tf-local");
  const overlays = textEngine?.data?.overlayEngines ?? [];
  const foreign = overlays.filter((e) => e instanceof TransientOverlay);
  check("외래 합성 소스 주입", foreign.length === 1, String(foreign.length));
  check(
    "소스 rect가 소비자 면 로컬 (음수 x: 스팬이 좌측 면 시작)",
    foreign[0] !== undefined && foreign[0].absRect.absLeft < 0,
    String(foreign[0]?.absRect.absLeft),
  );
  check(
    "소스 rect 폭 = 스팬 전폭",
    foreign[0] !== undefined && foreign[0].absRect.absWidth > 100,
    String(foreign[0]?.absRect.absWidth),
  );
}

// ═══ 2. 역방향 — 걸침 텍스트 T ← 다른 면 로컬 프레임 U ═══
console.log("\n[2] 역방향 — 걸침 텍스트가 다른 면 로컬 프레임 회피");
{
  const pages = [
    page(1, 5, [
      frame({ id: "span-text", left: 3, top: 0, width: 2, height: 10, zIndex: 0,
        crossPage: { direction: "next", destCount: 1, destWidth: 2 },
        children: text("tf-span", LONG) }),
    ]),
    page(2, 5, [
      frame({ id: "local-high", left: 0, top: 0, width: 2, height: 10, zIndex: 5 }),
    ]),
  ];
  const { pageEngines } = build(pages);
  const textEngine = pageEngines[0].findEngineById("tf-span");
  const overlays = textEngine?.data?.overlayEngines ?? [];
  const foreign = overlays.filter((e) => e instanceof TransientOverlay);
  check("역방향 외래 소스 주입", foreign.length === 1, String(foreign.length));
  check(
    "역방향 소스가 소유 면 로컬로 병진 (x ≥ 150)",
    foreign[0] !== undefined && foreign[0].absRect.absLeft >= 150,
    String(foreign[0]?.absRect.absLeft),
  );
}

// ═══ 3. 스팬×스팬 — 다른 소유 면의 두 걸침 프레임 ═══
console.log("\n[3] 스팬×스팬 — 서로 다른 소유 면의 걸침 프레임 교차");
{
  const pages = [
    page(1, 5, [
      frame({ id: "span-a", left: 3, top: 0, width: 2, height: 10, zIndex: 0,
        crossPage: { direction: "next", destCount: 1, destWidth: 3 },
        children: text("tf-a", LONG) }),
    ]),
    page(2, 5, [
      frame({ id: "span-b", left: 2, top: 0, width: 3, height: 10, zIndex: 5,
        crossPage: { direction: "next", destCount: 1, destWidth: 2 } }),
    ]),
    page(3, 5, []),
  ];
  const { pageEngines } = build(pages);
  const textEngine = pageEngines[0].findEngineById("tf-a");
  const overlays = textEngine?.data?.overlayEngines ?? [];
  const foreign = overlays.filter((e) => e instanceof TransientOverlay);
  check("스팬×스팬 외래 소스 주입", foreign.length === 1, String(foreign.length));
  check(
    "스팬×스팬 소스가 소유 면 로컬로 병진",
    foreign[0] !== undefined && foreign[0].absRect.absLeft >= 150,
    String(foreign[0]?.absRect.absLeft),
  );
}

// ═══ 4. 이미지 contour — 병진된 이미지 뷰 ═══
console.log("\n[4] 이미지 contour — contentElement가 병진된 이미지 뷰");
{
  const pages = [
    page(1, 5, [
      frame({ id: "span-image", left: 3, top: 0, width: 2, height: 10, zIndex: 2,
        crossPage: { direction: "next", destCount: 1, destWidth: 2 },
        children: { type: "image", id: "img-span", url: "", dpi: 72 } }),
    ]),
    page(2, 5, [
      frame({ id: "consumer-local-2", left: 0, top: 0, width: 2, height: 10, zIndex: 0,
        children: text("tf-local-2", LONG) }),
    ]),
  ];
  const { pageEngines } = build(pages);
  const textEngine = pageEngines[1].findEngineById("tf-local-2");
  const foreign = (textEngine?.data?.overlayEngines ?? []).filter((e) => e instanceof TransientOverlay);
  check("이미지 외래 소스 주입", foreign.length === 1, String(foreign.length));
  check(
    "contentElement = TransientImageOverlay (좌표 병진)",
    foreign[0]?.contentElement instanceof TransientImageOverlay,
    String(foreign[0]?.contentElement?.constructor?.name),
  );
}

// ═══ 5. 같은 소유 면 쌍 제외 ═══
console.log("\n[5] 같은 소유 면 — 외래 주입 제외 (형제 기계 위임)");
{
  const pages = [
    page(1, 5, [
      frame({ id: "local-a", left: 0, top: 0, width: 2, height: 10, zIndex: 2 }),
      frame({ id: "local-b", left: 2, top: 0, width: 2, height: 10, zIndex: 0,
        children: text("tf-b", LONG) }),
    ]),
    page(2, 5, []),
  ];
  const { pageEngines } = build(pages);
  const textEngine = pageEngines[0].findEngineById("tf-b");
  const foreign = (textEngine?.data?.overlayEngines ?? []).filter((e) => e instanceof TransientOverlay);
  check("같은 소유 면 외래 소스 0", foreign.length === 0, String(foreign.length));
}

// ═══ 6. 비걸침 문서 — 외래 소스 0 ═══
console.log("\n[6] 비걸침 문서 — 외래 소스 0 (0비용)");
{
  const pages = [
    page(1, 5, [frame({ id: "plain", left: 0, top: 0, width: 2, height: 10, children: text("tf-plain", LONG) })]),
    page(2, 5, []),
  ];
  const { pageEngines } = build(pages);
  const textEngine = pageEngines[0].findEngineById("tf-plain");
  const foreign = (textEngine?.data?.overlayEngines ?? []).filter((e) => e instanceof TransientOverlay);
  check("비걸침 외래 소스 0", foreign.length === 0, String(foreign.length));
}

console.log(`\n${failed === 0 ? "ALL PASS" : "FAILURES"}  — ${passed} passed, ${failed} failed`);
if (failed > 0) console.log(failures.map((f) => ` - ${f}`).join("\n"));
process.exit(failed === 0 ? 0 : 1);
