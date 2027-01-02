import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const scriptPath = join(__dirname, "verify-layout-ssot.mjs");

function runProbe(relPath, code) {
  const tmp = mkdtempSync(join(tmpdir(), "layout-ssot-"));
  try {
    const full = join(tmp, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, `${code}\n`, "utf8");
    execFileSync(process.execPath, [scriptPath, tmp], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, status: 0, stderr: "" };
  } catch (err) {
    return {
      ok: false,
      status: err?.status ?? -1,
      stderr: String(err?.stderr ?? ""),
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const mustFail = [
  // S-9
  ["components/layout/probe-s9.ts", "export const f = () => FontLoader.getInstance();"],
  ["components/layout/probe-s9-bracket.ts", 'export const f = () => FontLoader["getInstance"]();'],
  ["components/layout/probe-s9-rename.ts", 'import { FontLoader as FL } from "@/resource"; export const f = () => FL.getInstance();'],
  ["components/layout/probe-s9-alias.ts", "const getFL = FontLoader.getInstance; export const f = () => getFL();"],
  ["components/layout/probe-s9-ns.ts", "import * as R from '@/resource'; export const f = () => R.FontLoader.getInstance();"],
  ["components/layout/probe-s9-ctor-alias.ts", "const FL = FontLoader; export const f = () => FL.getInstance();"],
  ["components/layout/probe-s9-call.ts", "export const f = () => FontLoader.getInstance.call(FontLoader);"],
  ["components/layout/probe-s9-reflect.ts", "export const f = () => Reflect.apply(FontLoader.getInstance, FontLoader, []);"],
  // S-11a
  ["components/layout/probe-s11a.ts", "export const ppm = 96 / 25.4;"],
  ["edit/probe-s11a.ts", "export const mm = 10 * 25.40;"],
  ["edit/probe-s11a-number.ts", 'export const mm = Number("25.4");'],
  ["edit/probe-s11a-parsefloat.ts", 'export const mm = parseFloat("25.4");'],
  // S-12
  ["components/layout/probe-s12.ts", "export const d = (el: Element) => el.closest('x-layout-document');"],
  ["edit/probe-s12-upper.ts", "export const d = (el: Element) => el.closest('X-LAYOUT-DOCUMENT');"],
  ["edit/probe-s12-bracket.ts", "export const d = (el: Element) => el['closest']('x-layout-' + 'document');"],
  ["edit/probe-s12-raw.ts", "export const d = (el: Element) => el.closest(String.raw`x-layout-document`);"],
  ["edit/probe-s12-call.ts", "export const d = (el: Element) => el.closest.call(el, 'x-layout-document');"],
  ["edit/probe-s12-apply.ts", "export const d = (el: Element) => el.closest.apply(el, ['x-layout-document']);"],
  ["edit/probe-s12-destruct.ts", "export const d = (el: Element) => { const { closest } = el; return closest('x-layout-document'); };"],
  ["edit/probe-s12-ternary.ts", "export const d = (el: Element, c: boolean) => el.closest(c ? 'x-layout-document' : 'div');"],
];

for (const [relPath, code] of mustFail) {
  const res = runProbe(relPath, code);
  assert.equal(res.ok, false, `Expected violation for: ${relPath} :: ${code}`);
  assert.equal(res.status, 1, `Expected exit 1 for: ${relPath}`);
  assert.match(res.stderr, /FAIL: 레이아웃 공통 SSOT 우회/, `Expected violation stderr for: ${relPath}`);
}

const mustPass = [
  ["utils/host-context.ts", "export const f = () => FontLoader.getInstance(); export const d = (el: Element) => el.closest('x-layout-document');"],
  ["resource/font-loader.ts", "export const f = () => FontLoader.getInstance();"],
  ["constants/defaults.ts", "export const MM_PER_INCH = 25.4;"],
  ["components/layout/probe-ok.ts", "export const n = Math.round(10 * ppm); export const d = (el: Element) => el.closest('x-layout-page');"],
  ["components/layout/probe-ok-num.ts", 'export const n = Number("25.5"); export const d = (el: Element) => el.closest(String.raw`x-layout-page`);'],
];

for (const [relPath, code] of mustPass) {
  const res = runProbe(relPath, code);
  assert.equal(res.ok, true, `Unexpected violation for: ${relPath} :: ${code}\n${res.stderr}`);
}

console.log(`✓ verify-layout-ssot.test.mjs PASS (${mustFail.length} blocked, ${mustPass.length} allowed)`);
