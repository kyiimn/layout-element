/**
 * 다중 면 걸침 **편집**(insert·move·resize) 검증 (브라우저) — P4.
 *
 * `docs/CROSS_PAGE_FRAME.md` §10 계약을 실제 마우스 이벤트로 검증한다:
 * - insert: 행 경계를 넘는 드래그 → 소유 면에 descriptor 프레임 생성 + 스팬 해석 (T1)
 * - resize right: 끝 면 destWidth 확장, 소유 면 내로 축소하면 descriptor 소거
 * - move: 다른 면으로 완전 이동하면 소유 면 변경 + descriptor 소거
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-cross-page-edit-browser.mjs
 * ```
 *
 * @file scripts/verify-cross-page-edit-browser.mjs
 */

import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, "..");

const BASE_PORT = 5203;
const VERIFY_PAGE = "/examples/cross-page-edit-verify.html";
const BASE_URL = `http://localhost:${BASE_PORT}`;

const server = spawn("npx", ["vite", "dev", "--port", String(BASE_PORT), "--strictPort"], {
  cwd: pkgRoot,
  stdio: "pipe",
  shell: true,
});

/**
 * 서버 준비 대기.
 *
 * @returns {Promise<void>}
 */
async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`${BASE_URL}${VERIFY_PAGE}`);
      if (res.ok) return;
    } catch {
      // not ready
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("vite dev server not ready");
}

/**
 * 마우스 드래그.
 *
 * @param {import('@playwright/test').Page} page - 브라우저 페이지
 * @param {number} x1 - 시작 x
 * @param {number} y1 - 시작 y
 * @param {number} x2 - 끝 x
 * @param {number} y2 - 끝 y
 * @returns {Promise<void>}
 */
async function drag(page, x1, y1, x2, y2) {
  await page.mouse.move(x1, y1);
  await page.mouse.down();
  await page.mouse.move((x1 + x2) / 2, (y1 + y2) / 2, { steps: 5 });
  await page.mouse.move(x2, y2, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(250);
}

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

let browser;
try {
  await waitForServer();
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  await page.goto(`${BASE_URL}${VERIFY_PAGE}`, { waitUntil: "networkidle" });
  await page.waitForFunction(
    () => document.getElementById("ready-flag")?.textContent === "CROSS_PAGE_EDIT_READY",
    { timeout: 30_000 },
  );
  await page.waitForTimeout(400);

  const geom = await page.evaluate(() => {
    const doc = window.__doc;
    const p1 = doc.items.find((p) => p.pageNumber === 1);
    const p2 = doc.items.find((p) => p.pageNumber === 2);
    const r1 = p1.getBoundingClientRect();
    const r2 = p2.getBoundingClientRect();
    return {
      p1: { left: r1.left, top: r1.top, right: r1.right, bottom: r1.bottom },
      p2: { left: r2.left, top: r2.top, right: r2.right, bottom: r2.bottom },
      ppm: p1.ppm,
      span: (() => {
        const el = doc.querySelector("#span-1");
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width };
      })(),
    };
  });

  // ═══ 1. insert — 행 경계를 넘는 드래그 ═══
  await page.evaluate(() => {
    window.__doc.editManager.insertMode = { type: "frame", position: "static" };
  });
  await drag(
    page,
    geom.p1.right - 12,
    geom.p1.top + 40,
    geom.p2.left + 62,
    geom.p1.top + 90,
  );
  const inserted = await page.evaluate(() => {
    const doc = window.__doc;
    doc.editManager.insertMode = null;
    const p1 = doc.items.find((p) => p.pageNumber === 1);
    const frames = Array.from(p1.children).filter(
      (el) => el.localName === "x-layout-frame" && el.crossPage !== undefined,
    );
    const target = frames.find((el) => el.id !== "span-1");
    if (!target) return null;
    const engine = target.engine;
    return {
      id: target.id,
      crossPage: target.crossPage,
      zIndex: target.zIndex,
      span: engine?.crossPageSpan ?? null,
      inbound: doc.engine?.pageEngines?.map((pe) => pe.crossPageInbound.length) ?? [],
    };
  });
  check("insert — 걸침 프레임 생성", inserted !== null, String(inserted));
  check("insert — destCount=1", inserted?.crossPage?.destCount === 1, JSON.stringify(inserted?.crossPage));
  check("insert — destWidth ≥ 1", (inserted?.crossPage?.destWidth ?? 0) >= 1, JSON.stringify(inserted?.crossPage));
  check("insert — z-index ≥ 1 (D-12)", (inserted?.zIndex ?? 0) >= 1, String(inserted?.zIndex));
  check("insert — 엔진 스팬 해석 (T1)", inserted?.span != null, String(inserted?.span));
  check(
    "insert — 양 면 레지스트리 등록",
    Array.isArray(inserted?.inbound) && inserted.inbound[0] > 0 && inserted.inbound[1] > 0,
    JSON.stringify(inserted?.inbound),
  );

  // ═══ 2. resize right — destWidth 확장 ═══
  const resizeSetup = await page.evaluate(() => {
    const doc = window.__doc;
    const target = Array.from(doc.items.find((p) => p.pageNumber === 1).children).find(
      (el) => el.localName === "x-layout-frame" && el.crossPage !== undefined && el.id !== "span-1",
    );
    if (!target) return null;
    target.setAttribute("selected", "");
    target.layout();
    doc.editManager.layoutEditMode = { type: "move" };
    const handle = target.shadowRoot.querySelector('.resize-handle[data-handle="right"]');
    const r = handle?.getBoundingClientRect();
    const fr = target.getBoundingClientRect();
    return {
      id: target.id,
      before: target.crossPage?.destWidth ?? null,
      handle: r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null,
      frameRight: fr.right,
    };
  });
  check("resize — 우측 핸들 확보", resizeSetup?.handle != null, JSON.stringify(resizeSetup));
  if (resizeSetup?.handle) {
    const beforeRight = await page.evaluate((id) => {
      const el = window.__doc.querySelector(`#${CSS.escape(id)}`);
      return el?.getBoundingClientRect().right ?? 0;
    }, resizeSetup.id);
    await page.mouse.move(resizeSetup.handle.x, resizeSetup.handle.y);
    await page.mouse.down();
    await page.mouse.move(resizeSetup.handle.x + 90, resizeSetup.handle.y, { steps: 6 });
    await page.waitForTimeout(250);
    const mid = await page.evaluate((id) => {
      const el = window.__doc.querySelector(`#${CSS.escape(id)}`);
      return {
        destWidth: el?.crossPage?.destWidth ?? null,
        span: el?.engine?.crossPageSpan != null,
        right: el?.getBoundingClientRect().right ?? 0,
      };
    }, resizeSetup.id);
    check(
      "resize right — 드래그 중 라이브 destWidth 증가",
      (mid.destWidth ?? 0) > (resizeSetup.before ?? 0),
      `${resizeSetup.before} → ${mid.destWidth}`,
    );
    check(
      "resize right — 드래그 중 라이브 스팬 확장 (DOM 우단 이동)",
      mid.right > beforeRight + 20,
      `${beforeRight} → ${mid.right}`,
    );
    await page.mouse.up();
    await page.waitForTimeout(250);
    const after = await page.evaluate((id) => {
      const doc = window.__doc;
      const el = doc.querySelector(`#${CSS.escape(id)}`);
      return { destWidth: el?.crossPage?.destWidth ?? null, span: el?.engine?.crossPageSpan != null };
    }, resizeSetup.id);
    check("resize right — destWidth 증가", (after.destWidth ?? 0) > (resizeSetup.before ?? 0), `${resizeSetup.before} → ${after.destWidth}`);
    check("resize right — 스팬 유지", after.span === true);
  }

  // ═══ 3. resize right — 소유 면 내로 축소 → descriptor 소거 ═══
  const shrinkSetup = await page.evaluate((id) => {
    const doc = window.__doc;
    const el = doc.querySelector(`#${CSS.escape(id)}`);
    if (!el) return null;
    el.setAttribute("selected", "");
    el.layout();
    const handle = el.shadowRoot.querySelector('.resize-handle[data-handle="right"]');
    const r = handle?.getBoundingClientRect();
    const p1 = doc.items.find((p) => p.pageNumber === 1).getBoundingClientRect();
    return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2, ownerRight: p1.right } : null;
  }, resizeSetup?.id ?? "");
  if (shrinkSetup) {
    await drag(page, shrinkSetup.x, shrinkSetup.y, shrinkSetup.ownerRight - 20, shrinkSetup.y);
    const after = await page.evaluate((id) => {
      const doc = window.__doc;
      const el = doc.querySelector(`#${CSS.escape(id)}`);
      return { crossPage: el?.crossPage ?? null, span: el?.engine?.crossPageSpan != null };
    }, resizeSetup.id);
    check("resize shrink — descriptor 소거", after.crossPage === null, JSON.stringify(after.crossPage));
    check("resize shrink — 스팬 해제", after.span === false);
  }

  // ═══ 4. move — 다른 면으로 완전 이동 → 소유 면 변경 + descriptor 소거 ═══
  await page.evaluate(() => {
    const doc = window.__doc;
    doc.editManager.layoutEditMode = { type: "move" };
  });
  const moved = await page.evaluate(() => {
    const doc = window.__doc;
    const el = doc.querySelector("#span-1");
    const r = el.getBoundingClientRect();
    return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
  });
  await drag(page, moved.cx, moved.cy, geom.p2.left + 70, geom.p2.top + 40);
  const moveResult = await page.evaluate(() => {
    const doc = window.__doc;
    doc.editManager.layoutEditMode = false;
    const el = doc.querySelector("#span-1");
    const pageEl = el?.closest("x-layout-page");
    return { pageNumber: pageEl?.pageNumber ?? null, crossPage: el?.crossPage ?? null };
  });
  check("move — 새 소유 면으로 이동", moveResult.pageNumber === 2, String(moveResult.pageNumber));
  check("move — 비걸침 복귀 (descriptor 소거)", moveResult.crossPage === null, JSON.stringify(moveResult.crossPage));

  // ═══ 5. D3 — descriptor 보유 프레임에 rotation 설정 → descriptor 소거 ═══
  const d3 = await page.evaluate(() => {
    const doc = window.__doc;
    const p1 = doc.items.find((p) => p.pageNumber === 1);
    const el = p1.appendChildData({
      type: "frame", id: "d3-frame", left: 3, top: 60, width: 2, height: 4,
      position: "static", zIndex: 1,
      crossPage: { direction: "next", destCount: 1, destWidth: 2 },
    });
    doc.layout();
    const before = el.crossPage ?? null;
    el.rotation = 30;
    doc.layout();
    return { before, after: el.crossPage ?? null };
  });
  check("D3 — 회전 설정 전 descriptor 존재", d3.before !== null, JSON.stringify(d3.before));
  check("D3 — 회전 설정 후 descriptor 소거", d3.after === null, JSON.stringify(d3.after));

  check("페이지 에러 없음", pageErrors.length === 0, pageErrors.join(" | "));
} catch (error) {
  failed++;
  failures.push(`exception: ${error instanceof Error ? error.message : String(error)}`);
  console.log(`FAIL  exception — ${error instanceof Error ? error.message : String(error)}`);
} finally {
  await browser?.close();
  server.kill();
}

console.log(`\n${failed === 0 ? "ALL PASS" : "FAILURES"}  — ${passed} passed, ${failed} failed`);
if (failed > 0) console.log(failures.map((f) => ` - ${f}`).join("\n"));
process.exit(failed === 0 ? 0 : 1);
