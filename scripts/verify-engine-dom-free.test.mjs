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
    return { ok: true, status: 0, stderr: "" };
  } catch (err) {
    const e = err;
    return {
      ok: false,
      status: e?.status ?? -1,
      stderr: String(e?.stderr ?? ""),
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// P63.1-M-F + P63.2-M-A: Blocked cases (24 total)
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
  "export const { document: d } = globalThis;",
  "const { window: w } = self;",
  "const { navigator: n } = globalThis;",
  "export const img = new globalThis.Image();",
  'export const { "document": d } = globalThis;',
  'export const { ["document"]: d } = globalThis;',
  "export const { [`window`]: w } = self;",
  "let d: unknown; ({ document: d } = globalThis);",
  'let d: unknown; ({ ["document"]: d } = self);',
  "export const f = ({ document: d } = globalThis) => d;",
  "export const { a: { window: w } = globalThis } = { a: undefined as any };",
  'export const i = new globalThis["Image"]();',
  "export const I = globalThis.Image;",
  "export const { Image: Img } = globalThis;",
];
for (const snippet of mustFail) {
  const res = runCheck(snippet);
  assert.equal(res.ok, false, `Expected violation for: ${snippet}`);
  assert.equal(res.status, 1, `Expected exit status 1 for: ${snippet} (got ${res.status}: ${res.stderr})`);
  assert.match(res.stderr, /FAIL: src\/engine\/ 에서 DOM 참조/, `Expected violation stderr for: ${snippet}`);
}

// P63.1-M-F + P63.2-M-A: Allowed cases (8 total, 0 false positives)
const mustPass = [
  "export type DocMap = { document: number };",
  "export const obj = { document: 1 };",
  "export const ok = (s: string) => !/foo/.test(s);",
  "export const ratio = (a: number, b: number) => a / b;",
  "export const xs = (data: { items?: number[] }) => data?.items;",
  "export const pick = (res: { document: number }) => { const { document: d } = res; return d; };",
  "export const assign = (res: { document: number }) => { let d = 0; ({ document: d } = res); return d; };",
  "export const fromObj = (obj: { Image: string }) => obj.Image;",
];
for (const snippet of mustPass) {
  const res = runCheck(snippet);
  assert.equal(res.ok, true, `Unexpected violation for: ${snippet}\n${res.stderr}`);
}

console.log(`✓ verify-engine-dom-free.test.mjs PASS (${mustFail.length} blocked, ${mustPass.length} allowed)`);
