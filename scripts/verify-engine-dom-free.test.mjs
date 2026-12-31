import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const scriptSource = readFileSync(join(__dirname, "verify-engine-dom-free.mjs"), "utf8");

function runCheck(code) {
  const tmp = mkdtempSync(join(tmpdir(), "dom-free-p63-"));
  try {
    const engDir = join(tmp, "src", "engine");
    const scriptsDir = join(tmp, "scripts");
    execFileSync("mkdir", ["-p", engDir, scriptsDir]);
    const copiedScript = join(scriptsDir, "verify-engine-dom-free.mjs");
    writeFileSync(copiedScript, scriptSource, "utf8");
    writeFileSync(join(engDir, "probe.ts"), `${code}\n`, "utf8");
    execFileSync(process.execPath, [copiedScript], {
      cwd: tmp,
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

// P63-M-L (T3-05): Bypass attempts must FAIL
const mustFail = [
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

// Legitimate code must PASS (0 false positives)
const mustPass = [
  "export const ok = (s: string) => !/foo/.test(s);",
  "export type DocMap = { document: number };",
  "export const ratio = (a: number, b: number) => a / b;",
];
for (const snippet of mustPass) {
  assert.equal(runCheck(snippet), true, `Unexpected violation for: ${snippet}`);
}

console.log(`✓ verify-engine-dom-free.test.mjs PASS (${mustFail.length} blocked, ${mustPass.length} allowed)`);
