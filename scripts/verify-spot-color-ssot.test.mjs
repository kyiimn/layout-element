import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const scriptPath = join(__dirname, "verify-spot-color-ssot.mjs");

function runProbe(relPath, code) {
  const tmp = mkdtempSync(join(tmpdir(), "spot-color-ssot-"));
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

// 규칙 S-1/S-2/S-3/S-4 각각 2건 — 총 8 blocked
const mustFail = [
  // S-1
  ["engine/color-resolver-copy.ts", 'export const a = "e\\u0301".normalize("NFC");'],
  ["utils/css-color-copy.ts", "export const b = (s: string) => s.normalize('NFC');"],
  // S-2
  ["components/layout/probe.ts", 'export const f = (el: Element) => el.setAttribute("data-overprint", "true");'],
  ["edit/probe.ts", "export const g = (el: Element) => el.removeAttribute('data-overprint');"],
  // S-3
  ["components/layout/probe2.ts", 'export const f = (a: unknown, b: unknown) => isVisibleColorOverprint(a as string, b as boolean);'],
  ["utils/note-band-dom.ts", 'export const g = (a: unknown, b: unknown) => isTextFillOverprintActive(a as string, b as boolean);'],
  // S-4
  ["components/layout/probe3.ts", 'export const f = (spec: unknown) => isZeroInkPrintColorSpec(spec as never);'],
  ["utils/color-probe.ts", 'export const g = (spec: unknown) => isZeroInkPrintColorSpec(spec as never);'],
];

for (const [relPath, code] of mustFail) {
  const res = runProbe(relPath, code);
  assert.equal(res.ok, false, `Expected S-rule violation for: ${relPath} :: ${code}`);
  assert.equal(res.status, 1, `Expected exit status 1 for: ${relPath} (got ${res.status}: ${res.stderr})`);
  assert.match(res.stderr, /FAIL: 공통 별색 엔진 SSOT 우회/, `Expected violation stderr for: ${relPath}`);
}

// 규칙 S-1/S-2/S-3/S-4 각각 2건 — 총 8 allowed
const mustPass = [
  // S-1 allowed: plate-identity.ts 본체 + NFD 정규화
  ["engine/spot-color/plate-identity.ts", 'export const a = "e\\u0301".normalize("NFC");'],
  ["engine/plate-util.ts", 'export const b = (s: string) => s.normalize("NFD");'],
  // S-2 allowed: dom-paint-applier.ts 본체 + 다른 속성
  ["utils/dom-paint-applier.ts", 'export const f = (el: Element) => el.setAttribute("data-overprint", "true");'],
  ["components/layout/probe.ts", 'export const g = (el: Element) => el.setAttribute("data-overprint-count", "0");'],
  // S-3 allowed: css-color.ts 정의 + note-band-dom.ts 외부 유틸 소비
  ["utils/css-color.ts", "export const isVisibleColorOverprint = (_a: string, _b: boolean) => true;"],
  ["utils/other.ts", 'export const f = (a: string, b: boolean) => isTextFillOverprintActive(a, b);'],
  // S-4 allowed: surface-paint-engine.ts 본체(스코프 밖) + 유사 이름 함수
  ["engine/spot-color/surface-paint-engine.ts", 'export const f = (spec: unknown) => isZeroInkPrintColorSpec(spec as never);'],
  ["components/layout/probe3.ts", 'export const f = (spec: unknown) => isZeroInkPrintColorSpecValue(spec as never);'],
];

for (const [relPath, code] of mustPass) {
  const res = runProbe(relPath, code);
  assert.equal(res.ok, true, `Unexpected violation for: ${relPath} :: ${code}\n${res.stderr}`);
}

console.log(`✓ verify-spot-color-ssot.test.mjs PASS (${mustFail.length} blocked, ${mustPass.length} allowed)`);
