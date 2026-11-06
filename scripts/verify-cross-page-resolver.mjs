/**
 * 다중 면 걸침 해석기 정합성 검증 (Node, DOM-free) — P1.
 *
 * `docs/CROSS_PAGE_FRAME.md` rev 3 §4(해석기)·§3.3(레지스트리) 계약을 검증한다.
 *
 * 검증 항목:
 *  1. static 2면 기하 — 렌더 사각형·스팬 폭·오프셋·복합 단
 *  2. static 3면 기하 — 중간 면 전체 관통
 *  3. absolute 2면 기하 — mm 기반 스팬 폭
 *  4. 소거 규칙 — 행 초과/비연속/회전/정렬 불일치/destWidth·destWidthMm 범위 외
 *  5. 회전 쿼드 자동 걸침 — 2면 교차, 비교차는 null
 *  6. DocumentEngine 해석 단계 — 레지스트리 생성·z-index 하한·로컬 좌표 환산
 *  7. round-trip — descriptor 보존 + absWidth 오버라이드/복원
 *  8. 비걸침 문서 — 레지스트리 0, 선언 기하 불변
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-cross-page-resolver.mjs
 * ```
 *
 * @file scripts/verify-cross-page-resolver.mjs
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
const { resolveCrossPage, resolveRotatedCrossPage } = await import("../src/engine/cross-page-span.ts");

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

const EPS = 0.01;

/**
 * 근사 비교.
 *
 * @param {number} a - 실제값
 * @param {number} b - 기대값
 * @returns {boolean} EPS 이내면 true
 */
const near = (a, b) => Math.abs(a - b) <= EPS;

/**
 * PageData를 만든다.
 *
 * @param {object} o - 옵션
 * @param {number} o.number - pageNumber
 * @param {number|number[]} [o.columns=6] - 컬럼 정의
 * @param {number|number[]} [o.gap=3] - 갭 정의
 * @param {number} [o.paddingLeft=10] - 좌 패딩
 * @param {number} [o.paddingRight=10] - 우 패딩
 * @param {number} [o.paddingTop=10] - 상 패딩
 * @param {number} [o.paddingBottom=10] - 하 패딩
 * @param {number} [o.width=257] - 페이지 폭
 * @param {number} [o.height=370] - 페이지 높이
 * @returns {object} PageData
 */
function page(o) {
  const {
    number,
    columns = 6,
    gap = 3,
    paddingLeft = 10,
    paddingRight = 10,
    paddingTop = 10,
    paddingBottom = 10,
    width = 257,
    height = 370,
  } = o;
  return {
    id: `page-${number}`,
    pageNumber: number,
    width,
    height,
    paddingTop,
    paddingRight,
    paddingBottom,
    paddingLeft,
    columns,
    gap,
    paragraphStyle: { lineGap: 1.2 },
    textStyle: { fontSize: 4, fontFamily: "Myoungjo" },
    children: [],
  };
}

/**
 * 문서 컨테이너를 만든다.
 *
 * @param {object[]} pages - PageData 배열
 * @param {object} [o] - 문서 옵션
 * @param {'left'|'right'} [o.pageStart='left'] - 페이지 시작 방향
 * @param {number} [o.spreadPages=2] - 스프레드 면 수
 * @returns {object} DocumentData
 */
function doc(pages, o = {}) {
  return {
    id: "doc",
    width: 257,
    height: 370,
    columns: 6,
    gap: 3,
    pageStart: o.pageStart ?? "left",
    spreadPages: o.spreadPages ?? 2,
    paragraphStyle: { lineGap: 1.2 },
    textStyle: { fontSize: 4, fontFamily: "Myoungjo" },
    pages,
  };
}

/**
 * 걸침 프레임 FrameData를 만든다.
 *
 * @param {object} o - 옵션 (`left`/`width`/`top`/`height`/`destCount`/`destWidth`/`destWidthMm` 등)
 * @returns {object} FrameData
 */
function frame(o) {
  const {
    id = "span-frame",
    position = "static",
    left,
    top = 0,
    width,
    height = 20,
    zIndex = 0,
    crossPage,
    rotation,
    children = { type: "text-frame", id: "span-text", content: "가나다" },
  } = o;
  return {
    type: "frame",
    id,
    position,
    left,
    top,
    width,
    height,
    zIndex,
    ...(crossPage ? { crossPage } : {}),
    ...(rotation !== undefined ? { rotation } : {}),
    children,
  };
}

/**
 * 2면 문서의 PageEngine/DocumentEngine을 만든다.
 *
 * @param {object[]} pageDatas - PageData 배열
 * @param {object[]} ownerChildren - 소유 면(첫 페이지) 자식 FrameData
 * @param {object} [docOptions] - 문서 옵션
 * @returns {{docEngine: object, pageEngines: object[]}}
 */
function buildDocument(pageDatas, ownerChildren, docOptions = {}) {
  const pageEngines = pageDatas.map((p) =>
    PageEngine.create(p, fontLoader, colorRegistry, 3.78),
  );
  pageEngines[0].layout(ownerChildren);
  for (let i = 1; i < pageEngines.length; i++) pageEngines[i].layout([]);

  const docEngine = DocumentEngine.create(
    doc(pageDatas, docOptions),
    fontLoader,
    colorRegistry,
    3.78,
  );
  docEngine.adoptPageEngines(pageEngines);
  docEngine.layout();
  return { docEngine, pageEngines };
}

// ═══ 1. static 2면 기하 ═══
console.log("\n[1] static 2면 — 렌더 사각형·스팬 폭·오프셋·복합 단");
{
  const pages = [page({ number: 1 }), page({ number: 2 })];
  const res = resolveCrossPage(doc(pages), pages[0], frame({
    left: 4, width: 2, height: 20,
    crossPage: { direction: "next", destCount: 1, destWidth: 2 },
  }));

  check("해석 성공", res !== null);
  if (res) {
    check("pageNumbers = [1,2]", JSON.stringify(res.pageNumbers) === "[1,2]", JSON.stringify(res.pageNumbers));
    check("offsets = [0,257]", near(res.offsets[0], 0) && near(res.offsets[1], 257), JSON.stringify(res.offsets));
    check("renderRect.left = 170", near(res.renderRect.left, 170), String(res.renderRect.left));
    check("renderRect.top = paddingTop 10", near(res.renderRect.top, 10), String(res.renderRect.top));
    check("renderRect.height = 95.2 (마지막 라인 갭 제외)", near(res.renderRect.height, 95.2), String(res.renderRect.height));
    check("spanWidth = 174 (77 + 거터 20 + 77)", near(res.spanWidthMm, 174), String(res.spanWidthMm));
    check("renderRect.width = spanWidth", near(res.renderRect.width, res.spanWidthMm));
    check("composite widths 4개", res.composite?.widths.length === 4, JSON.stringify(res.composite));
    check("composite gaps = [3,20,3]", JSON.stringify(res.composite?.gaps) === "[3,20,3]", JSON.stringify(res.composite?.gaps));
    check(
      "composite 불변식 Σwidths + Σgaps = spanWidth",
      res.composite !== undefined
        && near(
          res.composite.widths.reduce((a, b) => a + b, 0) + res.composite.gaps.reduce((a, b) => a + b, 0),
          res.spanWidthMm,
        ),
    );
  }
}

// ═══ 2. static 3면 기하 ═══
console.log("\n[2] static 3면 — 중간 면 전체 관통");
{
  const pages = [page({ number: 1 }), page({ number: 2 }), page({ number: 3 })];
  const res = resolveCrossPage(doc(pages, { spreadPages: 3 }), pages[0], frame({
    left: 4, width: 2, height: 20,
    crossPage: { direction: "next", destCount: 2, destWidth: 2 },
  }));

  check("해석 성공", res !== null);
  if (res) {
    check("pageNumbers = [1,2,3]", JSON.stringify(res.pageNumbers) === "[1,2,3]", JSON.stringify(res.pageNumbers));
    check("offsets = [0,257,514]", near(res.offsets[1], 257) && near(res.offsets[2], 514), JSON.stringify(res.offsets));
    check("spanWidth = 431 (77 + 20 + 237 + 20 + 77)", near(res.spanWidthMm, 431), String(res.spanWidthMm));
    check("composite widths 10개 (2 + 6 + 2)", res.composite?.widths.length === 10, String(res.composite?.widths.length));
    check("composite gaps 9개", res.composite?.gaps.length === 9, String(res.composite?.gaps.length));
    check(
      "composite 불변식 Σwidths + Σgaps = spanWidth",
      res.composite !== undefined
        && near(
          res.composite.widths.reduce((a, b) => a + b, 0) + res.composite.gaps.reduce((a, b) => a + b, 0),
          res.spanWidthMm,
        ),
    );
  }
}

// ═══ 3. absolute 2면 기하 ═══
console.log("\n[3] absolute 2면 — mm 기반 스팬 폭");
{
  const pages = [page({ number: 1 }), page({ number: 2 })];
  const ownerContentWidth = 237;
  const res = resolveCrossPage(doc(pages), pages[0], frame({
    position: "absolute",
    left: ownerContentWidth - 40, width: 40, top: 10, height: 30,
    crossPage: { direction: "next", destCount: 1, destWidthMm: 40 },
  }));

  check("해석 성공", res !== null);
  if (res) {
    check("renderRect.left = paddingLeft + left = 207", near(res.renderRect.left, 207), String(res.renderRect.left));
    check("renderRect.top = paddingTop + top = 20", near(res.renderRect.top, 20), String(res.renderRect.top));
    check("spanWidth = 100 (40 + 20 + 40)", near(res.spanWidthMm, 100), String(res.spanWidthMm));
    check("height = 30", near(res.renderRect.height, 30), String(res.renderRect.height));
    check("absolute composite = 세그먼트당 1단 (2개)", res.composite?.widths.length === 2, JSON.stringify(res.composite));
  }
}

// ═══ 4. 소거 규칙 ═══
console.log("\n[4] 소거 규칙 — 무효 descriptor → null");
{
  const two = [page({ number: 1 }), page({ number: 2 })];

  check(
    "행 경계 초과 (page2 → destCount 1)",
    resolveCrossPage(doc(two), two[1], frame({
      left: 4, width: 2,
      crossPage: { direction: "next", destCount: 1, destWidth: 2 },
    })) === null,
  );

  check(
    "회전 설정 + descriptor → null (D3)",
    resolveCrossPage(doc(two), two[0], frame({
      left: 4, width: 2, rotation: 30,
      crossPage: { direction: "next", destCount: 1, destWidth: 2 },
    })) === null,
  );

  check(
    "destCount 0 → null",
    resolveCrossPage(doc(two), two[0], frame({
      left: 4, width: 2,
      crossPage: { direction: "next", destCount: 0, destWidth: 2 },
    })) === null,
  );

  check(
    "슬롯 비연속 (page2 없음) → null",
    resolveCrossPage(doc([page({ number: 1 })]), page({ number: 1 }), frame({
      left: 4, width: 2,
      crossPage: { direction: "next", destCount: 1, destWidth: 2 },
    })) === null,
  );

  check(
    "정적 정렬 불일치 (left+width=5) → null",
    resolveCrossPage(doc(two), two[0], frame({
      left: 3, width: 2,
      crossPage: { direction: "next", destCount: 1, destWidth: 2 },
    })) === null,
  );

  check(
    "destWidth 0 → null",
    resolveCrossPage(doc(two), two[0], frame({
      left: 4, width: 2,
      crossPage: { direction: "next", destCount: 1, destWidth: 0 },
    })) === null,
  );

  check(
    "destWidth > terminal columnCount → null",
    resolveCrossPage(doc(two), two[0], frame({
      left: 4, width: 2,
      crossPage: { direction: "next", destCount: 1, destWidth: 7 },
    })) === null,
  );

  check(
    "절대 destWidthMm 0 → null",
    resolveCrossPage(doc(two), two[0], frame({
      position: "absolute", left: 197, width: 40, height: 30,
      crossPage: { direction: "next", destCount: 1, destWidthMm: 0 },
    })) === null,
  );

  check(
    "절대 정렬 불일치 → null",
    resolveCrossPage(doc(two), two[0], frame({
      position: "absolute", left: 100, width: 40, height: 30,
      crossPage: { direction: "next", destCount: 1, destWidthMm: 40 },
    })) === null,
  );

  check(
    "descriptor 없음 → null",
    resolveCrossPage(doc(two), two[0], frame({ left: 4, width: 2 })) === null,
  );
}

// ═══ 5. 회전 쿼드 자동 걸침 ═══
console.log("\n[5] 회전 쿼드 자동 걸침");
{
  const pages = [page({ number: 1 }), page({ number: 2 })];
  const crossing = resolveRotatedCrossPage(doc(pages), pages[0], frame({
    left: 4, width: 2, top: 10, height: 40, rotation: 30,
  }));
  check("2면 교차 해석 성공", crossing !== null);
  if (crossing) {
    check("pageNumbers = [1,2]", JSON.stringify(crossing.pageNumbers) === "[1,2]", JSON.stringify(crossing.pageNumbers));
    check("쿼드 정점 4개", crossing.quad.length === 4);
    check("AABB가 두 면에 걸침 (right > 257)", crossing.aabb.right > 257, String(crossing.aabb.right));
  }

  const inside = resolveRotatedCrossPage(doc(pages), pages[0], frame({
    left: 0, width: 2, top: 10, height: 10, rotation: 5,
  }));
  check("1면 내부 회전 → null", inside === null);

  const noRotation = resolveRotatedCrossPage(doc(pages), pages[0], frame({ left: 4, width: 2 }));
  check("회전 없음 → null", noRotation === null);
}

// ═══ 6. DocumentEngine 해석 단계 — 레지스트리 ═══
console.log("\n[6] DocumentEngine — 레지스트리·z-index 하한·로컬 환산");
{
  const pages = [page({ number: 1 }), page({ number: 2 })];
  const spanFrame = frame({
    id: "span-frame",
    left: 4, width: 2, height: 20, zIndex: 0,
    crossPage: { direction: "next", destCount: 1, destWidth: 2 },
  });
  const { pageEngines } = buildDocument(pages, [spanFrame]);

  const ownerInbound = pageEngines[0].crossPageInbound;
  const destInbound = pageEngines[1].crossPageInbound;

  check("소유 면 유입 1건", ownerInbound.length === 1, String(ownerInbound.length));
  check("걸친 면 유입 1건", destInbound.length === 1, String(destInbound.length));
  check("frameId 일치", ownerInbound[0]?.frameId === "span-frame", ownerInbound[0]?.frameId);
  check("ownerPageNumber = 1", ownerInbound[0]?.ownerPageNumber === 1);
  check("z-index 하한 1 강제 (D-12)", ownerInbound[0]?.zIndex === 1, String(ownerInbound[0]?.zIndex));
  check("소유 면 로컬 left = 170", near(ownerInbound[0]?.renderRectLocal.left ?? NaN, 170));
  check("걸친 면 로컬 left = 170 - 257 = -87", near(destInbound[0]?.renderRectLocal.left ?? NaN, -87), String(destInbound[0]?.renderRectLocal.left));
  check("걸친 면 로컬 폭 = 스팬 폭 174", near(destInbound[0]?.renderRectLocal.width ?? NaN, 174));
  check("contentType = text-frame", ownerInbound[0]?.contentType === "text-frame");
  check("textWrapMode = bounding-box (기본)", ownerInbound[0]?.textWrapMode === "bounding-box", String(ownerInbound[0]?.textWrapMode));
}

// ═══ 7. round-trip + absWidth 오버라이드 ═══
console.log("\n[7] round-trip — descriptor 보존 + absWidth 오버라이드/복원");
{
  const pages = [page({ number: 1 }), page({ number: 2 })];
  const spanFrame = frame({
    id: "span-frame",
    left: 4, width: 2, height: 20,
    crossPage: { direction: "next", destCount: 1, destWidth: 2 },
  });
  const { pageEngines } = buildDocument(pages, [spanFrame]);
  const engine = pageEngines[0].childFrameEngines[0];

  check("absWidth = 스팬 폭 174", near(engine.absWidth, 174), String(engine.absWidth));
  check("선언 width는 불변 (2)", engine.width === 2, String(engine.width));

  const data = engine.extractData;
  check(
    "extractData.crossPage 보존",
    JSON.stringify(data.crossPage) === JSON.stringify({ direction: "next", destCount: 1, destWidth: 2 }),
    JSON.stringify(data.crossPage),
  );
  check("extractData.left = 4 (선언값)", data.left === 4, String(data.left));
  check("extractData.width = 2 (선언값)", data.width === 2, String(data.width));

  engine.clearCrossPageSpan();
  check("clear 후 absWidth = 선언 폭 77", near(engine.absWidth, 77), String(engine.absWidth));

  const pageData = pageEngines[0].extractData;
  check(
    "페이지 extractData children에 crossPage 보존",
    JSON.stringify(pageData.children?.[0]?.crossPage) === JSON.stringify({ direction: "next", destCount: 1, destWidth: 2 }),
  );
}

// ═══ 8. 회전 레지스트리 — 오버라이드 없음 ═══
console.log("\n[8] 회전 자동 걸침 레지스트리");
{
  const pages = [page({ number: 1 }), page({ number: 2 })];
  const rotated = frame({
    id: "rot-frame",
    left: 4, width: 2, top: 10, height: 40, rotation: 30, zIndex: 0,
  });
  const { pageEngines } = buildDocument(pages, [rotated]);
  const engine = pageEngines[0].childFrameEngines[0];

  check("소유 면 유입 1건", pageEngines[0].crossPageInbound.length === 1);
  check("걸친 면 유입 1건", pageEngines[1].crossPageInbound.length === 1);
  check("rotationDeg = 30", pageEngines[1].crossPageInbound[0]?.rotationDeg === 30);
  check("회전은 폭 오버라이드 없음 (R-4)", engine.crossPageSpan === null);
  check("absWidth는 선언 폭 77", near(engine.absWidth, 77), String(engine.absWidth));
}

// ═══ 9. 비걸침 문서 — 0비용 경로 ═══
console.log("\n[9] 비걸침 문서 — 레지스트리 0·선언 기하 불변");
{
  const pages = [page({ number: 1 }), page({ number: 2 })];
  const plain = frame({ id: "plain-frame", left: 0, width: 3, height: 10 });
  const { pageEngines } = buildDocument(pages, [plain]);
  const engine = pageEngines[0].childFrameEngines[0];

  check("유입 레지스트리 0", pageEngines[0].crossPageInbound.length === 0 && pageEngines[1].crossPageInbound.length === 0);
  check("absWidth = 선언 폭", near(engine.absWidth, 37 * 3 + 3 * 2), String(engine.absWidth));
  check("crossPageSpan 없음", engine.crossPageSpan === null);
}

console.log(`\n${failed === 0 ? "ALL PASS" : "FAILURES"}  — ${passed} passed, ${failed} failed`);
if (failed > 0) console.log(failures.map((f) => ` - ${f}`).join("\n"));
process.exit(failed === 0 ? 0 : 1);
