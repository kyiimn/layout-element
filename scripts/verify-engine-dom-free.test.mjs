import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const scriptPath = join(__dirname, "verify-engine-dom-free.mjs");

function runCheck(code) {
  const tmp = mkdtempSync(join(tmpdir(), "dom-free-p631-"));
  try {
    writeFileSync(join(tmp, "probe.ts"), `${code}\n`, "utf8");
    execFileSync(process.execPath, [scriptPath, tmp], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return true;
  } catch {
    return false;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// P63.1-M-F: Blocked cases (10 total)
const mustFail = [
  'const r = /\\/*/; export const g = globalThis["document"]; const e = "*/";',
  'export const g = globalThis[("document")];',
  'export const g = (globalThis as any)[(("window" as const))];',
  "export const g = globalThis[`document`];",
  "export const x = width! / 2; export const d = document.body; export const z = a / b;",
  "export const d = ok ? document : null;",
  'const u = "https://x"; export const g = globalThis["document"];',
  'export const g = globalThis["document" as const];',
  "export const ce = customElements;",
  "export const sel = getSelection();",
];
for (const snippet of mustFail) {
  assert.equal(runCheck(snippet), false, `Expected violation for: ${snippet}`);
}

// P63.1-M-F: Allowed cases (5 total, 0 false positives)
const mustPass = [
  "export type DocMap = { document: number };",
  "export const obj = { document: 1 };",
  "export const ok = (s: string) => !/foo/.test(s);",
  "export const ratio = (a: number, b: number) => a / b;",
  "export const xs = (data: { items?: number[] }) => data?.items;",
];
for (const snippet of mustPass) {
  assert.equal(runCheck(snippet), true, `Unexpected violation for: ${snippet}`);
}

console.log(`✓ verify-engine-dom-free.test.mjs PASS (${mustFail.length} blocked, ${mustPass.length} allowed)`);
