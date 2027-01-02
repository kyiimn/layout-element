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
  // S-1 (P74): spread args, String.raw, conditional mode, trim/join folding
  ["engine/norm-spread-nfc.ts", 'export const f = (s: string) => s.normalize(...["NFC"]);'],
  ["engine/norm-spread-empty.ts", 'export const f = (s: string) => s.normalize(...[]);'],
  ["engine/norm-string-raw.ts", "export const f = (s: string) => s.normalize(String.raw`NFC`);"],
  ["engine/norm-conditional.ts", 'export const f = (s: string, c: boolean) => s.normalize(c ? "NFC" : "NFD");'],
  ["engine/norm-trim.ts", 'export const f = (s: string) => s.normalize(" NFC ".trim());'],
  ["engine/norm-join.ts", 'export const f = (s: string) => s.normalize(["N", "F", "C"].join(""));'],
  ["engine/norm-bind.ts", 'export const f = (s: string) => s.normalize.bind(s, "NFC");'],
  // S-2 (P74): Object.assign multi-source/identifier, Reflect/Object define/set/delete, call/apply/Reflect.apply/spread
  ["components/layout/probe-object-assign-multi.ts", 'export const f = (el: HTMLElement) => { Object.assign(el.dataset, { a: 1 }, { overprint: "true" }); };'],
  ["components/layout/probe-object-assign-ident.ts", 'export const f = (el: HTMLElement) => { const d = { overprint: "true" }; Object.assign(el.dataset, d); };'],
  ["components/layout/probe-object-define.ts", 'export const f = (el: HTMLElement) => { Object.defineProperty(el.dataset, "overprint", { value: "true" }); };'],
  ["components/layout/probe-reflect-define.ts", 'export const f = (el: HTMLElement) => { Reflect.defineProperty(el.dataset, "overprint", { value: "true" }); };'],
  ["components/layout/probe-reflect-set.ts", 'export const f = (el: HTMLElement) => { Reflect.set(el.dataset, "overprint", "true"); };'],
  ["components/layout/probe-reflect-delete.ts", 'export const f = (el: HTMLElement) => { Reflect.deleteProperty(el.dataset, "overprint"); };'],
  ["components/layout/probe-attr-call.ts", 'export const f = (el: Element) => { el.setAttribute.call(el, "data-overprint", "true"); };'],
  ["components/layout/probe-attr-apply.ts", 'export const f = (el: Element) => { el.setAttribute.apply(el, ["data-overprint", "true"]); };'],
  ["components/layout/probe-attr-reflect-apply.ts", 'export const f = (el: Element) => { Reflect.apply(el.setAttribute, el, ["data-overprint", "true"]); };'],
  ["components/layout/probe-attr-spread.ts", 'export const f = (el: Element) => { el.setAttribute(...["data-overprint", "true"]); };'],
  ["components/layout/probe-attr-spread-ident.ts", 'export const f = (el: Element) => { const args = ["data-overprint", "true"]; el.setAttribute(...args); };'],
  ["components/layout/probe-attr-spread-unknown.ts", 'export const f = (el: Element, args: string[]) => { el.setAttribute(...args); };'],
  // S-3 (P74): utils scope expansion + call/apply/bind/Reflect.apply unwrapping
  ["utils/other.ts", 'export const f = (a: string, b: boolean) => isTextFillOverprintActive(a, b);'],
  ["components/layout/probe-s3-call.ts", 'export const f = (a: string, b: boolean) => isVisibleColorOverprint.call(null, a, b);'],
  ["components/layout/probe-s3-apply.ts", 'export const f = (a: string, b: boolean) => isVisibleColorOverprint.apply(null, [a, b]);'],
  ["components/layout/probe-s3-bind.ts", 'export const f = (a: string, b: boolean) => isVisibleColorOverprint.bind(null, a, b);'],
  ["components/layout/probe-s3-reflect.ts", 'export const f = (a: string, b: boolean) => Reflect.apply(isVisibleColorOverprint, null, [a, b]);'],
  ["utils/probe-s3-utils.ts", 'export const f = (a: string, b: boolean) => isVisibleColorOverprint(a, b);'],
  // S-4 (P74): call/apply/bind/Reflect.apply unwrapping
  ["components/layout/probe-s4-call.ts", 'export const f = (spec: unknown) => isZeroInkPrintColorSpec.call(null, spec as never);'],
  ["components/layout/probe-s4-apply.ts", 'export const f = (spec: unknown) => isZeroInkPrintColorSpec.apply(null, [spec as never]);'],
  ["components/layout/probe-s4-reflect.ts", 'export const f = (spec: unknown) => Reflect.apply(isZeroInkPrintColorSpec, null, [spec as never]);'],
  // S-2 (P75): Object.defineProperties / removeNamedItem / removeNamedItemNS / spread+trailing / ternary .call
  ["components/layout/probe-object-define-properties.ts", 'export const f = (el: HTMLElement) => { Object.defineProperties(el.dataset, { overprint: { value: "true" } }); };'],
  ["components/layout/probe-remove-named-item.ts", 'export const f = (el: Element) => { el.attributes.removeNamedItem("data-overprint"); };'],
  ["components/layout/probe-remove-named-item-ns.ts", 'export const f = (el: Element) => { el.attributes.removeNamedItemNS(null, "data-overprint"); };'],
  ["components/layout/probe-attr-spread-trailing.ts", 'export const f = (el: Element, args: string[]) => { el.setAttribute(...args, "true"); };'],
  ["components/layout/probe-attr-ternary-call.ts", 'export const f = (el: Element, cond: boolean) => { (cond ? el.setAttribute : el.removeAttribute).call(el, "data-overprint", "true"); };'],
  ["components/layout/probe-s3-ternary-call.ts", 'export const f = (a: string, b: boolean, cond: boolean) => (cond ? isVisibleColorOverprint : isTextFillOverprintActive).call(null, a, b);'],
  ["components/layout/probe-s4-ternary-call.ts", 'export const f = (spec: unknown, cond: boolean) => (cond ? isZeroInkPrintColorSpec : isZeroInkPrintColorSpec).call(null, spec as never);'],
  // S-5..S-8 (WU-15) blocked cases
  ["components/layout/probe-s5-singleton.ts", 'export const f = () => ColorRegistry.getInstance();'],
  ["edit/probe-s6-forbidden.ts", 'export const f = (k: string) => FORBIDDEN_SWATCH_KEYS.has(k);'],
  ["components/layout/probe-s7-ceil-ppm.ts", 'export const f = (mm: number, ppm: number) => Math.ceil(mm * ppm);'],
  ["edit/probe-s8-dup-inline-eq.ts", 'export function inlineStyleEqual(a: unknown, b: unknown) { return a === b; }'],
  ["edit/probe-s8-dup-inline-eq-const.ts", 'const inlineStyleEqual = (a: unknown, b: unknown) => a === b;'],
  // S-5..S-8 (PU-07) bypass hardening blocked cases
  ["components/layout/probe-s5-bracket.ts", 'export const f = () => ColorRegistry["getInstance"]();'],
  ["components/layout/probe-s5-rename-import.ts", 'import { ColorRegistry as CR } from "@/resource"; export const f = () => CR.getInstance();'],
  ["components/layout/probe-s5-alias.ts", 'const getInst = ColorRegistry.getInstance; export const f = () => getInst();'],
  ["edit/probe-s6-bracket.ts", 'export const f = (k: string) => FORBIDDEN_SWATCH_KEYS["has"](k);'],
  ["edit/probe-s6-destruct.ts", 'const { has } = FORBIDDEN_SWATCH_KEYS; export const f = (k: string) => has(k);'],
  ["components/layout/probe-s7-bracket.ts", 'export const f = (mm: number, ppm: number) => Math["ceil"](mm * ppm);'],
  ["components/layout/probe-s7-alias.ts", 'const ceil = Math.ceil; export const f = (mm: number, ppm: number) => ceil(mm * ppm);'],
  ["edit/probe-s8-method.ts", 'export const o = { inlineStyleEqual(a: unknown, b: unknown) { return a === b; } };'],
  ["edit/probe-s8-export-alias.ts", 'const myEq = (a: unknown, b: unknown) => a === b; export { myEq as inlineStyleEqual };'],
  // S-10 (NG-17): raw Array.isArray inside engine/spot-color/
  ["engine/spot-color/foo.ts", 'export const f = (x: unknown) => Array.isArray(x);'],
  ["engine/spot-color/foo-bracket.ts", 'export const f = (x: unknown) => Array["isArray"](x);'],
  ["engine/spot-color/foo-destruct.ts", 'const { isArray } = Array; export const f = (x: unknown) => isArray(x);'],
  ["engine/spot-color/foo-alias.ts", 'const checkArr = Array.isArray; export const f = (x: unknown) => checkArr(x);'],
  // S-10 (NGR-06) bypass hardening
  ["engine/spot-color/foo-globalthis.ts", 'export const f = (x: unknown) => globalThis.Array.isArray(x);'],
  ["engine/spot-color/foo-reflect.ts", 'export const f = (x: unknown) => Reflect.apply(Array.isArray, null, [x]);'],
  ["engine/spot-color/foo-call.ts", 'export const f = (x: unknown) => Array.isArray.call(null, x);'],
  ["engine/spot-color/foo-ctor-alias.ts", 'const A = Array; export const f = (x: unknown) => A.isArray(x);'],
  ["engine/spot-color/foo-cond.ts", 'export const f = (c: boolean, x: unknown) => (c ? Array.isArray : safeIsArray)(x);'],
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
  // S-3 allowed: css-color.ts 정의 + 스코프 밖 유틸/엔진 소비
  ["utils/css-color.ts", "export const isVisibleColorOverprint = (_a: string, _b: boolean) => true;"],
  ["engine/other.ts", 'export const f = (a: string, b: boolean) => isTextFillOverprintActive(a, b);'],
  ["utils/color-safe.ts", 'export const f = (el: HTMLElement) => { el.dataset.overprintCount = "0"; };'],
  // S-1 (P74) allowed: NFD variants of new folding paths
  ["engine/norm-spread-nfd.ts", 'export const f = (s: string) => s.normalize(...["NFD"]);'],
  ["engine/norm-string-raw-nfd.ts", "export const f = (s: string) => s.normalize(String.raw`NFD`);"],
  ["engine/norm-conditional-nfd.ts", 'export const f = (s: string, c: boolean) => s.normalize(c ? "NFD" : "NFD");'],
  ["engine/norm-trim-nfd.ts", 'export const f = (s: string) => s.normalize(" NFD ".trim());'],
  ["engine/norm-join-nfd.ts", 'export const f = (s: string) => s.normalize(["N", "F", "D"].join(""));'],
  // S-2 (P74) allowed: non-overprint object keys / other attributes
  ["components/layout/probe-object-assign-ident-ok.ts", 'export const f = (el: HTMLElement) => { const d = { overprintCount: "0" }; Object.assign(el.dataset, d); };'],
  ["components/layout/probe-attr-other.ts", 'export const f = (el: Element) => { el.setAttribute.call(el, "data-x", "1"); };'],
  // S-4 allowed: surface-paint-engine.ts 본체(스코프 밖) + 유사 이름 함수
  ["engine/spot-color/surface-paint-engine.ts", 'export const f = (spec: unknown) => isZeroInkPrintColorSpec(spec as never);'],
  ["components/layout/probe3.ts", 'export const f = (spec: unknown) => isZeroInkPrintColorSpecValue(spec as never);'],
  // S-2 (P75) allowed: non-overprint defineProperties key
  ["components/layout/probe-object-define-properties-ok.ts", 'export const f = (el: HTMLElement) => { Object.defineProperties(el.dataset, { overprintCount: { value: "0" } }); };'],
  // scopeStack (P75) allowed: 파라미터/로컬 섀도잉은 외부 상수·별칭으로 오해하지 않는다
  ["edit/probe-shadow-alias.ts", 'import { isZeroInkPrintColorSpec as isZero } from "@/engine"; export const f = (isZero: (s: unknown) => boolean) => isZero(1 as never);'],
  ["engine/norm-shadow-const.ts", 'const mode = "NFC"; export const f = (s: string, mode: string) => s.normalize(mode);'],
  // S-5..S-8 (WU-15) allowed cases
  ["utils/host-context.ts", 'export const f = () => ColorRegistry.getInstance();'],
  ["engine/spot-color/plate-identity.ts", 'export const f = (k: string) => FORBIDDEN_SWATCH_KEYS.has(k);'],
  ["engine/spot-color/safe-record.ts", 'export const f = (mm: number, ppm: number) => Math.ceil(mm * ppm);'],
  ["engine/paragraph-text-utils.ts", 'export function inlineStyleEqual(a: unknown, b: unknown) { return a === b; }'],
  // PU-07 allowed cases
  ["engine/probe-s6-safe-record-no-forbidden-has.ts", 'export const f = (k: string) => isForbiddenSwatchKey(k);'],
  ["components/layout/probe-s7-non-ppm-alias.ts", 'const ceil = Math.ceil; export const f = (x: number, y: number) => ceil(x * y);'],
  // S-10 (NG-17) allowed cases
  ["engine/spot-color/safe-record.ts", 'export const f = (x: unknown) => Array.isArray(x);'],
  ["engine/spot-color/foo-ok.ts", 'export const f = (x: unknown, localMap: Record<string, unknown>) => safeIsArray(x) && Object.keys(localMap).length > 0;'],
];

for (const [relPath, code] of mustPass) {
  const res = runProbe(relPath, code);
  assert.equal(res.ok, true, `Unexpected violation for: ${relPath} :: ${code}\n${res.stderr}`);
}

console.log(`✓ verify-spot-color-ssot.test.mjs PASS (${mustFail.length} blocked, ${mustPass.length} allowed)`);
