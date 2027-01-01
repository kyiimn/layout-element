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

// 규칙 S-1/S-2/S-3/S-4 기본 + 우회 벡터 차단 검증
const mustFail = [
  // S-1: direct, 0-arg default NFC, undefined arg, bracket access, string concat
  ["engine/color-resolver-copy.ts", 'export const a = "e\\u0301".normalize("NFC");'],
  ["utils/css-color-copy.ts", "export const b = (s: string) => s.normalize('NFC');"],
  ["engine/zero-arg-norm.ts", "export const c = (s: string) => s.normalize();"],
  ["engine/undef-norm.ts", "export const d = (s: string) => s.normalize(undefined);"],
  ["engine/bracket-norm.ts", 'export const e = (s: string) => s["normalize"]("NF" + "C");'],
  // S-2: setAttribute/removeAttribute/toggleAttribute/setAttributeNS/dataset/destructured/bracket/concat
  ["components/layout/probe.ts", 'export const f = (el: Element) => el.setAttribute("data-overprint", "true");'],
  ["edit/probe.ts", "export const g = (el: Element) => el.removeAttribute('data-overprint');"],
  ["components/layout/probe-toggle.ts", 'export const f = (el: Element) => el.toggleAttribute("data-overprint", true);'],
  ["components/layout/probe-ns.ts", 'export const f = (el: Element) => el.setAttributeNS(null, "data-overprint", "true");'],
  ["components/layout/probe-dataset.ts", 'export const f = (el: HTMLElement) => { el.dataset.overprint = "true"; };'],
  ["components/layout/probe-dataset-del.ts", 'export const f = (el: HTMLElement) => { delete el.dataset["overprint"]; };'],
  ["components/layout/probe-bracket.ts", 'export const f = (el: Element) => el["setAttribute"]("data-" + "overprint", "true");'],
  ["edit/probe-destruct.ts", 'export const f = (el: Element) => { const { setAttribute } = el; setAttribute("data-overprint", "true"); };'],
  // S-1: P72 normalize.call / normalize.apply
  ["engine/norm-call.ts", 'export const c1 = (s: string) => s.normalize.call(s, "NFC");'],
  ["engine/norm-apply.ts", 'export const c2 = (s: string) => String.prototype.normalize.apply(s, ["NFC"]);'],
  // S-1: P72.1 Reflect.apply(normalize)
  ["engine/norm-reflect-apply.ts", 'export const c3 = (s: string) => Reflect.apply(s.normalize, s, ["NFC"]); export const c4 = (s: string) => Reflect.apply(String.prototype.normalize, s, ["NFC"]);'],
  // S-2: P72 case-insensitive DATA-OVERPRINT + setAttributeNode
  ["components/layout/probe-upper.ts", 'export const u = (el: Element) => el.setAttribute("DATA-OVERPRINT", "true");'],
  ["components/layout/probe-node.ts", 'export const n = (el: Element, attr: Attr) => el.setAttributeNode(attr);'],
  // S-1: P73 String.prototype destructuring/alias + let mode variable
  ["engine/norm-destruct.ts", 'const { normalize } = String.prototype; export const d1 = (s: string) => normalize.call(s, "NFC");'],
  ["engine/norm-var-alias.ts", 'const norm = String.prototype.normalize; export const d2 = (s: string) => norm.call(s, "NFC");'],
  ["engine/norm-let-mode.ts", 'let mode = "NFC"; export const d3 = (s: string) => s.normalize(mode);'],
  // S-2: P73 Object.assign dataset + alias + destructured dataset + logical assignment
  ["components/layout/probe-object-assign.ts", 'export const f = (el: HTMLElement) => { Object.assign(el.dataset, { overprint: "true" }); };'],
  ["components/layout/probe-object-assign-alias.ts", 'export const f = (el: HTMLElement) => { const ds = el.dataset; Object.assign(ds, { overprint: "true" }); };'],
  ["components/layout/probe-dataset-destruct.ts", 'export const f = (el: HTMLElement) => { const { dataset } = el; dataset.overprint = "true"; };'],
  ["components/layout/probe-dataset-nullish.ts", 'export const f = (el: HTMLElement) => { el.dataset.overprint ??= "true"; };'],
  ["components/layout/probe-dataset-or.ts", 'export const f = (el: HTMLElement) => { el.dataset.overprint ||= "true"; };'],
  ["components/layout/probe-dataset-and.ts", 'export const f = (el: HTMLElement) => { el.dataset.overprint &&= "true"; };'],
  // S-3: direct & import alias
  ["components/layout/probe2.ts", 'export const f = (a: unknown, b: unknown) => isVisibleColorOverprint(a as string, b as boolean);'],
  ["utils/note-band-dom.ts", 'export const g = (a: unknown, b: unknown) => isTextFillOverprintActive(a as string, b as boolean);'],
  ["components/layout/probe2-alias.ts", 'import { isVisibleColorOverprint as checkOp } from "@/utils/css-color"; export const f = (a: string, b: boolean) => checkOp(a, b);'],
  // S-4: direct & import alias
  ["components/layout/probe3.ts", 'export const f = (spec: unknown) => isZeroInkPrintColorSpec(spec as never);'],
  ["utils/color-probe.ts", 'export const g = (spec: unknown) => isZeroInkPrintColorSpec(spec as never);'],
  ["edit/probe3-alias.ts", 'import { isZeroInkPrintColorSpec as isZero } from "@/engine"; export const f = (spec: unknown) => isZero(spec as never);'],
];

for (const [relPath, code] of mustFail) {
  const res = runProbe(relPath, code);
  assert.equal(res.ok, false, `Expected S-rule violation for: ${relPath} :: ${code}`);
  assert.equal(res.status, 1, `Expected exit status 1 for: ${relPath} (got ${res.status}: ${res.stderr})`);
  assert.match(res.stderr, /FAIL: 공통 별색 엔진 SSOT 우회/, `Expected violation stderr for: ${relPath}`);
}

// 규칙 S-1/S-2/S-3/S-4 허용 케이스
const mustPass = [
  // S-1 allowed: plate-identity.ts 본체 + NFD 정규화
  ["engine/spot-color/plate-identity.ts", 'export const a = "e\\u0301".normalize("NFC");'],
  ["engine/plate-util.ts", 'export const b = (s: string) => s.normalize("NFD");'],
  // S-1 allowed: P72 normalize.call NFD
  ["engine/norm-call-nfd.ts", 'export const c1 = (s: string) => s.normalize.call(s, "NFD");'],
  // S-1 allowed: P72.1 Reflect.apply generic function
  ["engine/reflect-apply-safe.ts", 'export const c5 = (fn: (a: string) => string, obj: unknown, args: unknown[]) => Reflect.apply(fn, obj, args);'],
  // S-2 allowed: dom-paint-applier.ts 본체 + 다른 속성/dataset 키
  ["utils/dom-paint-applier.ts", 'export const f = (el: Element) => el.setAttribute("data-overprint", "true");'],
  ["components/layout/probe-upper-ok.ts", 'export const g = (el: Element) => el.setAttribute("DATA-OVERPRINT-COUNT", "0");'],
  ["components/layout/probe.ts", 'export const g = (el: Element) => el.setAttribute("data-overprint-count", "0");'],
  ["components/layout/probe-ds-ok.ts", 'export const g = (el: HTMLElement) => { el.dataset.overprintCount = "0"; };'],
  // S-1 allowed: let NFD mode + destructured normalize NFD
  ["engine/norm-let-nfd.ts", 'let mode = "NFD"; export const d4 = (s: string) => s.normalize(mode);'],
  ["engine/norm-destruct-nfd.ts", 'const { normalize } = String.prototype; export const d5 = (s: string) => normalize.call(s, "NFD");'],
  // S-2 allowed: unrelated Object.assign / non-overprint dataset keys
  ["components/layout/probe-object-assign-ok.ts", 'export const g = (obj: Record<string, unknown>) => { Object.assign(obj, { overprint: true }); };'],
  ["components/layout/probe-ds-alias-ok.ts", 'export const g = (el: HTMLElement) => { const ds = el.dataset; ds.overprintCount = "0"; };'],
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
