/**
 * 다중 면 걸침 **화면 렌더**(Option C) 검증 (브라우저) — P3.
 *
 * `docs/CROSS_PAGE_FRAME.md` §6 계약을 실제 화면에서 검증한다:
 * - 관여 면만 paint containment 완화(`contain: style`), 비관여 면은 기존 유지
 * - 걸침 프레임이 소유 면 요소 하나로 페이지 경계를 넘어 페인트 (투영 요소 부재)
 * - D-12 z-index 하한(≥ 1) — 후속 면 로컬 프레임과의 z 교차
 * - 가상화 pin — 걸친 면 마운트 시 소유 면도 마운트 유지 (§6.5)
 * - 의도치 않은 넘침 없음 (비관여 면 자식은 면 내부)
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-cross-page-render-browser.mjs
 * ```
 *
 * @file scripts/verify-cross-page-render-browser.mjs
 */

import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, "..");

const BASE_PORT = 5201;
const VERIFY_PAGE = "/examples/cross-page-verify.html";

const BASE_URL_CANDIDATES = [
  "http://localhost:5174",
  "http://localhost:5175",
  "http://localhost:5173",
];

/**
 * 후보 URL이 이 패키지의 Vite 서버인지 검증한다.
 *
 * @param {string} url - 후보 base URL
 * @returns {Promise<boolean>} 검증 페이지 서빙 여부
 */
async function probe(url) {
  try {
    const res = await fetch(`${url}${VERIFY_PAGE}`);
    if (!res.ok) return false;
    return (await res.text()).includes("<title>Cross Page Render Verify</title>");
  } catch {
    return false;
  }
}

let baseUrl = null;
let server = null;
for (const cand of BASE_URL_CANDIDATES) {
  if (await probe(cand)) {
    baseUrl = cand;
    break;
  }
}
if (!baseUrl) {
  server = spawn("npx", ["vite", "dev", "--port", String(BASE_PORT), "--strictPort"], {
    cwd: pkgRoot,
    stdio: "pipe",
    shell: true,
  });
  const spawnedUrl = `http://localhost:${BASE_PORT}`;
  let ready = false;
  for (let i = 0; i < 60; i++) {
    if (await probe(spawnedUrl)) {
      ready = true;
      baseUrl = spawnedUrl;
      break;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!ready) {
    server.kill();
    throw new Error(`vite dev server not ready on ${spawnedUrl}`);
  }
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 400, height: 600 } });
const pageErrors = [];
page.on("pageerror", (err) => pageErrors.push(err.message));
await page.goto(`${baseUrl}${VERIFY_PAGE}`, { waitUntil: "networkidle" });
await page.waitForFunction(
  () => document.getElementById("ready-flag")?.textContent === "CROSS_PAGE_RENDER_READY",
  { timeout: 30_000 },
);
await page.waitForTimeout(600);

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

const snapshot = await page.evaluate(() => {
  const doc = window.__doc;
  const pages = doc.items;
  const byNumber = (n) => pages.find((p) => p.pageNumber === n);
  const p1 = byNumber(1);
  const p2 = byNumber(2);
  const p3 = byNumber(3);
  const rootOf = (p) => p.shadowRoot.querySelector("div");
  const rect = (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  };
  const span = doc.querySelector("#cp-3");
  const partial = doc.querySelector("#cp-partial");
  const rotSpan = doc.querySelector("#cp-rot");
  const partialText = partial?.querySelector("x-layout-text-frame");
  const zLocal = doc.querySelector("#z-local");
  const zHigh = doc.querySelector("#z-high");
  const plain = doc.querySelector("#plain-1");
  return {
    pageCount: pages.length,
    contain: {
      p1: rootOf(p1)?.style.contain,
      p2: rootOf(p2)?.style.contain,
      p3: rootOf(p3)?.style.contain,
    },
    p1: rect(p1),
    p2: rect(p2),
    p3: rect(p3),
    doc: rect(doc),
    span: rect(span),
    partial: rect(partial),
    rotSpan: rect(rotSpan),
    rotZ: getComputedStyle(rotSpan).zIndex,
    rotDescriptor: rotSpan?.crossPage ?? null,
    rotActive: doc.engine?.findEngineById("cp-rot")?.isCrossPageSpanActive ?? false,
    rotOverride: doc.engine?.findEngineById("cp-rot")?.crossPageSpan ?? null,
    rotInbound: (() => {
      const entry = (doc.engine?.pageEngines?.[1]?.crossPageInbound ?? []).find((e) => e.frameId === "cp-rot");
      return entry ? { frameId: entry.frameId, rotationDeg: entry.rotationDeg, zIndex: entry.zIndex } : null;
    })(),
    partialText: partialText ? rect(partialText) : null,
    partialShadow: partialText ? getComputedStyle(partialText).boxShadow : null,
    plain: rect(plain),
    spanZ: getComputedStyle(span).zIndex,
    zLocalZ: getComputedStyle(zLocal).zIndex,
    zHighZ: getComputedStyle(zHigh).zIndex,
    projectionCount: document.querySelectorAll("x-layout-cross-projection").length,
    ownerIds: doc.crossPageOwnerPageIds,
    foreignOverlays: (() => {
      const frame = doc.querySelector("#cp-3");
      const content = frame?.engine?.contentElement;
      const overlays = content?.data?.overlayEngines ?? [];
      return overlays.filter((e) => e?.constructor?.name === "TransientOverlay").length;
    })(),
  };
});

check("페이지 3개", snapshot.pageCount === 3, String(snapshot.pageCount));

const containHas = (value, token) => new Set(String(value ?? "").split(/\s+/).filter(Boolean)).has(token);

check("소유 면 contain 완화 (paint 없음, style 유지)", containHas(snapshot.contain.p1, "style") && !containHas(snapshot.contain.p1, "paint"), String(snapshot.contain.p1));
check("걸친 면 contain 완화 (paint 없음, style 유지)", containHas(snapshot.contain.p2, "style") && !containHas(snapshot.contain.p2, "paint"), String(snapshot.contain.p2));
check(
  "비관여 면 contain 유지 (layout+paint+style)",
  containHas(snapshot.contain.p3, "layout") && containHas(snapshot.contain.p3, "paint") && containHas(snapshot.contain.p3, "style"),
  String(snapshot.contain.p3),
);

check("투영 요소 부재 (음성 검증)", snapshot.projectionCount === 0, String(snapshot.projectionCount));
check(
  "걸침 프레임이 소유 면 우측 경계를 넘어 페인트",
  snapshot.span.right > snapshot.p1.right + 5,
  `${snapshot.span.right} vs ${snapshot.p1.right}`,
);
check(
  "부분 걸침 프레임도 우측 경계를 넘음",
  snapshot.partial.right > snapshot.p1.right + 5,
  `${snapshot.partial.right} vs ${snapshot.p1.right}`,
);
check(
  "걸침 프레임이 문서 경계를 넘지 않음",
  snapshot.span.right <= snapshot.doc.right + 1,
  `${snapshot.span.right} vs ${snapshot.doc.right}`,
);

check(
  "행 내 페이지 상단 정렬 (A7 — top 평행이동 0 가정)",
  Math.abs(snapshot.span.top - snapshot.p1.top) <= 1,
  `${snapshot.span.top} vs ${snapshot.p1.top}`,
);

check("걸침 프레임 z-index ≥ 1 (D-12)", Number(snapshot.spanZ) >= 1, snapshot.spanZ);

check("회전 자동 걸침 — 쿼드가 2면 교차", snapshot.rotSpan.right > snapshot.p1.right + 1, `${snapshot.rotSpan.right} vs ${snapshot.p1.right}`);
check("회전 자동 걸침 — z-index ≥ 1", Number(snapshot.rotZ) >= 1, snapshot.rotZ);
check("회전 자동 걸침 — descriptor 없음 (D-10)", snapshot.rotDescriptor === null, JSON.stringify(snapshot.rotDescriptor));
check("회전 자동 걸침 — 엔진 활성 플래그", snapshot.rotActive === true);
check("회전 자동 걸침 — 폭 오버라이드 없음 (R-4)", snapshot.rotOverride === null, JSON.stringify(snapshot.rotOverride));
check(
  "회전 자동 걸침 — 레지스트리 rotationDeg=30",
  snapshot.rotInbound !== null && snapshot.rotInbound.rotationDeg === 30,
  JSON.stringify(snapshot.rotInbound),
);
check("로컬 z=0 프레임은 걸침보다 아래", Number(snapshot.zLocalZ) < Number(snapshot.spanZ), `${snapshot.zLocalZ} vs ${snapshot.spanZ}`);
check("로컬 z=5 프레임은 걸침보다 위", Number(snapshot.zHighZ) > Number(snapshot.spanZ), `${snapshot.zHighZ} vs ${snapshot.spanZ}`);

check(
  "비관여 면 자식이 면 내부에 머묾 (의도치 않은 넘침 없음)",
  snapshot.plain.left >= snapshot.p3.left - 1 && snapshot.plain.right <= snapshot.p3.right + 1,
  `${snapshot.plain.left}..${snapshot.plain.right} vs ${snapshot.p3.left}..${snapshot.p3.right}`,
);

check(
  "P5 — 걸침 텍스트에 외래 오버랩 소스 주입",
  snapshot.foreignOverlays >= 1,
  JSON.stringify(await page.evaluate(() => globalThis.__foreignDebug)),
);

check(
  "걸침 소유 면 id 파생",
  Array.isArray(snapshot.ownerIds) && snapshot.ownerIds.includes("doc-p1"),
  JSON.stringify(snapshot.ownerIds),
);

check(
  "오버플로 표시는 inset (경계 안쪽 — 면 밖 새어나옴 없음)",
  typeof snapshot.partialShadow === "string" && snapshot.partialShadow.includes("inset"),
  String(snapshot.partialShadow),
);
check(
  "오버플로 문단 host가 문서 경계 내부",
  snapshot.partialText !== null
    && snapshot.partialText.left >= snapshot.doc.left - 1
    && snapshot.partialText.right <= snapshot.doc.right + 1,
  snapshot.partialText ? `${snapshot.partialText.left}..${snapshot.partialText.right} vs ${snapshot.doc.left}..${snapshot.doc.right}` : "null",
);

await page.evaluate(() => window.__attachManager());
await page.waitForTimeout(400);
await page.evaluate(() => window.scrollTo(600, 0));
await page.waitForTimeout(900);
const mounted = await page.evaluate(() => window.__manager.mountedIds);
check(
  "가상화 pin — 걸친 면(p2) 마운트 시 소유 면(p1)도 마운트 유지",
  mounted.includes("doc-p1") && mounted.includes("doc-p2"),
  JSON.stringify(mounted),
);

check("페이지 에러 없음", pageErrors.length === 0, pageErrors.join(" | "));

await browser.close();
if (server) server.kill();

console.log(`\n${failed === 0 ? "ALL PASS" : "FAILURES"}  — ${passed} passed, ${failed} failed`);
if (failed > 0) console.log(failures.map((f) => ` - ${f}`).join("\n"));
process.exit(failed === 0 ? 0 : 1);
