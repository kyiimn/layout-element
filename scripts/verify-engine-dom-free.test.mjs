import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const scriptPath = join(__dirname, "verify-engine-dom-free.mjs");

function runCheck(code) {
  return runCheckFile("probe.ts", code);
}

function runCheckFile(filename, code) {
  const tmp = mkdtempSync(join(tmpdir(), "dom-free-p631-"));
  try {
    writeFileSync(join(tmp, filename), `${code}\n`, "utf8");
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

// P63.1-M-F + P63.2-M-A + P64-M-E + P65-M-G + P66-M-E + P67-M-F + P68-M-G + P69..P71.3.1: Blocked cases (203 total)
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
  'export const g = globalThis["doc" + "ument"];',
  'export const g = globalThis[`doc${"ument"}`];',
  'export const { ["doc" + "ument"]: d } = globalThis;',
  "export const d = global.document;",
  'export const g = global["window"];',
  "const g = globalThis; export const d = g.document;",
  'const g = globalThis as any; export const d = g["doc" + "ument"];',
  "const g = self; const { document: d } = g;",
  "for (const { document: d } of [globalThis]) { void d; }",
  "let d: unknown; for ({ document: d } of [globalThis]) { void d; }",
  "export const x = new XMLHttpRequest();",
  "export const h = history.length;",
  "export const n = navigator;",
  "export const r = new Range();",
  "export const i = new Image();",
  "export function a() { const g = globalThis; return g.document; }",
  'export const g = globalThis.globalThis["document"];',
  "export const n = globalThis.globalThis.navigator;",
  "export const i = new globalThis.self.Image();",
  "export const { document: d } = globalThis.globalThis;",
  "const g = globalThis || self; export const d = g.document;",
  "export const { document: d } = globalThis ?? {};",
  "export const { document: d } = (0, globalThis);",
  'export const d = Reflect.get(globalThis, "document");',
  "const { g } = { g: globalThis }; export const d = g.document;",
  "for (const g of [globalThis]) { void g.document; }",
  "export const p = new Path2D();",
  'export const d = Reflect["get"](globalThis, "document");',
  "const { a: { g } } = { a: { g: globalThis } }; export const d = g.document;",
  "const [[g]] = [[globalThis]]; export const d = g.document;",
  "export const { document: d } = { ...globalThis };",
  "let g: any; for (g of [globalThis]) { void g.document; }",
  "for (const { g } of [{ g: globalThis }]) { void g.document; }",
  "let g: any; ({ g } = { g: globalThis }); export const d = g.document;",
  "let g: any; [g] = [globalThis]; export const d = g.document;",
  "const { g = globalThis } = {} as any; export const d = g.document;",
  "export function f(g: any = globalThis) { return g.document; }",
  'const k = "document"; export const d = globalThis[k];',
  "export const d = Object.assign({}, globalThis).document;",
  'export const d = Object.getOwnPropertyDescriptor(globalThis, "document");',
  "export const vs = Object.values({ a: globalThis });",
  'export const fn = Function("return document");',
  'export const fn2 = new Function("return 1");',
  'export const m = import("../utils/css-color");',
  "for (const k in { a: globalThis }) { void k; }",
  "const g = globalThis; for (const k in { g }) { void k; }",
  "for (const k in globalThis) { void k; }",
  "const g = globalThis; export const vs1 = Object.values({ g });",
  "export const vs2 = Object.values({ ...globalThis });",
  "export const vs3 = Object.values(globalThis);",
  'export const vs4 = Object["values"]({ a: globalThis });',
  'export const a1 = Object["assign"]({}, globalThis);',
  "export const ds = Object.getOwnPropertyDescriptors(globalThis);",
  "export const es = Object.entries({ a: globalThis });",
  'export const rd = Reflect.getOwnPropertyDescriptor(globalThis, "document");',
  // P69-M-H (WU-P69-09): +8 blocked AST symmetry cases
  "const O = Object; export const v = O.values({ a: globalThis });",
  'const R = Reflect; export const d = R.get(globalThis, "document");',
  "const P = Proxy; export const d = new P(globalThis, {}).document;",
  "export const d = Object.create(globalThis).document;",
  "export const d = Object.freeze(globalThis).document;",
  "export const d = Object.seal(globalThis).document;",
  'export const d = Object.fromEntries([["g", globalThis]]); export const x = Object.values(d);',
  'const o: Record<string, unknown> = {}; Object.defineProperty(o, "g", { value: globalThis }); export const d = o.document;',
  // P69.1-M-D (WU-P69.1-04): +6 blocked descriptor & shorthand getter cases
  "const o: Record<string, unknown> = {}; Object.defineProperty(o, 'g', { get() { return globalThis; } }); export const d = o.document;",
  "const o: Record<string, unknown> = {}; Object.defineProperties(o, { g: { value: globalThis } }); export const d = o.document;",
  "const o: Record<string, unknown> = {}; Object.defineProperties(o, { g: { get() { return globalThis; } } }); export const d = o.document;",
  "const o = Object.create(null, { g: { value: globalThis } }); export const d = o.document;",
  "const o = Object.create(null, { g: { get() { return globalThis; } } }); export const d = o.document;",
  "const o: Record<string, unknown> = {}; Reflect.defineProperty(o, 'g', { get() { return globalThis; } }); export const d = o.document;",
  // P69.2-M-D (WU-P69.2-02): +11 blocked variable/spread/shorthand/fn-ref/multi-return cases
  "const desc = { value: globalThis }; const o: any = {}; Object.defineProperty(o, 'g', desc); export const d = o.document;",
  "const desc = { get() { return globalThis; } }; const o: any = {}; Object.defineProperty(o, 'g', desc); export const d = o.document;",
  "const desc = { value: globalThis }; const o: any = {}; Reflect.defineProperty(o, 'g', desc); export const d = o.document;",
  "const props = { g: { value: globalThis } }; const o: any = {}; Object.defineProperties(o, props); export const d = o.document;",
  "const props = { g: { value: globalThis } }; const o: any = Object.create(null, props); export const d = o.document;",
  "const inner = { value: globalThis }; const o: any = {}; Object.defineProperty(o, 'g', { ...inner }); export const d = o.document;",
  "const inner = { g: { value: globalThis } }; const o: any = {}; Object.defineProperties(o, { ...inner }); export const d = o.document;",
  "const g = { value: globalThis }; const o: any = {}; Object.defineProperties(o, { g }); export const d = o.document;",
  "const get = () => globalThis; const o: any = {}; Object.defineProperty(o, 'g', { get }); export const d = o.document;",
  "function getter() { return globalThis; } const o: any = {}; Object.defineProperty(o, 'g', { get: getter }); export const d = o.document;",
  "const cond = false; const { g } = { get g() { if (cond) return 1; return globalThis; } }; export const d = g.document;",
  // P70-M-H (WU-P70-09): +14 blocked 3-axis cases (dynamic exec, static import, taint propagation)
  'export const x = eval("document");',
  'export const x = (0, eval)("document");',
  'export const x = globalThis.eval("document");',
  'export const x = (() => {}).constructor("return document")();',
  'export const x = Reflect.apply(Function, null, ["return document"]);',
  'const { globalThis: g } = globalThis; export const x = g["document"];',
  'const { self: s } = globalThis; export const x = s["window"];',
  'const o: any = {}; Object.setPrototypeOf(o, globalThis); export const x = o["document"];',
  'const box = { g: globalThis }; export const x = box.g["document"];',
  'const arr = [globalThis]; for (const g of arr) { void g["document"]; }',
  'export const p = new Proxy({}, { get: () => globalThis });',
  'export class C { g = globalThis; }',
  "import { x } from '../components/layout/frame.element'; export const y = x;",
  "export { resolveCssColorName } from '../utils/css-color';",
  // P71-M-I (WU-P71-11): +10 blocked cases (specifier ?/#, require, dynamic exec alias, push taint, Reflect.apply(Reflect.get), let builtin alias)
  "import { x } from '../utils/css-color?raw'; export const y = x;",
  "import { x } from '../utils/css-color#frag'; export const y = x;",
  "export const m = require('../utils/css-color');",
  "export const m = globalThis.require('../components/layout/frame.element');",
  "export const r = createRequire(import.meta.url);",
  "export const bm = process.getBuiltinModule('node:fs');",
  "const e = eval; export const x = e('1');",
  "const f = Function; export const x = new f('return 1');",
  "const arr: unknown[] = []; arr.push(globalThis); for (const g of arr) { void (g as any)['document']; }",
  "export const v = Reflect.apply(Reflect.get, null, [globalThis, 'document']);",
  "const base = { g: globalThis }; const { g } = { ...base }; export const d = g.document;",
  "let O = Object; export const k = O.values({ a: globalThis });",
  // P71.1-M-I (WU-P71.1-07): +25 structural evaluator blocked cases
  "export const x = [eval][0]('1');",
  "export const x = [Function][0]('return 1');",
  "export const x = { e: eval }.e('1');",
  "export const x = { e: eval }['e']('1');",
  "const { e } = { e: eval }; export const x = e('1');",
  "export const x = eval.call(null, '1');",
  "export const x = eval.apply(null, ['1']);",
  "export const x = Function.bind(null, 'return 1')();",
  "const f = Function.call; export const x = f(null, 'return 1');",
  "const c = (() => {}).constructor; export const x = new c('return 1');",
  "export const x = Reflect.construct(Function, ['return 1']);",
  "const req = require; export const m = req('../utils/css-color');",
  "const cr = createRequire; export const r = cr(import.meta.url);",
  "export const m = globalThis['require']('../utils/css-color');",
  "const p = process; export const bm = p.getBuiltinModule('node:fs');",
  "export const bm = process['getBuiltinModule']('node:fs');",
  "export const bm = globalThis.process.getBuiltinModule('node:fs');",
  "export const mm = process.mainModule;",
  "export const mm = process['mainModule'];",
  "export const u = import.meta['resolve']('../utils/css-color');",
  "const getG = () => globalThis; export const d = getG()['document'];",
  "const arr: unknown[] = []; arr.splice(0, 0, globalThis); for (const g of arr) { void (g as any)['document']; }",
  "const arr = [globalThis]; export const ds = arr.map((g) => g.document);",
  "const arr = [globalThis]; export const ds = arr.forEach((g) => { void g['document']; });",
  "const { get: rg } = Reflect; export const d = rg(globalThis, 'document');",
  // P71.2-M-I (WU-P71.2-07): +24 structural evaluator blocked cases
  "const idx = 0; export const x = [eval][idx]('1');",
  "export const x = [eval].at(0)('1');",
  "const arr = [eval]; export const x = arr.pop()('1');",
  "const [e] = [eval]; export const x = e('1');",
  "const obj = { e: eval }; export const x = obj.e('1');",
  "const obj = { e: eval }; export const x = obj['e']('1');",
  "const getE = () => eval; export const x = getE()('1');",
  "export const x = ((a) => a)(eval)('1');",
  "const f = eval || Function; export const x = f('1');",
  "const f = true ? eval : Function; export const x = f('1');",
  "const r = globalThis.require; export const m = r('../utils/css-color');",
  "const r = globalThis['require']; export const m = r('../utils/css-color');",
  "const { require: r } = globalThis; export const m = r('../utils/css-color');",
  "const { getBuiltinModule: gbm } = process; export const bm = gbm('node:fs');",
  "const { mainModule: mm } = process; export const x = mm;",
  "const im = import.meta; export const u = im.resolve('../utils/css-color');",
  "const im = import.meta; export const u = im['resolve']('../utils/css-color');",
  "const { resolve } = import.meta; export const u = resolve('../utils/css-color');",
  "const arr = [globalThis]; export const d = arr.at(0)['document'];",
  "const arr = [globalThis]; export const d = arr[0]['document'];",
  "const arr = [globalThis]; export const ds = arr.reduce((acc, g) => g['document'], 0);",
  "const getK = () => 'document'; export const d = globalThis[getK()];",
  "const make = (x) => x; export const d = make(globalThis)['document'];",
  "const handlers = { get: () => globalThis }; export const p = new Proxy({}, handlers);",
  // P71.2.1-M-I (WU-P71.2.1-06): +7 blocked double-call/wrapper/destructure/assign/join/nested/spread cases
  "export const x = x.constructor('return 1')();",
  "const { constructor: C } = (() => {}); C('return document')()",
  "Function.prototype.call.call(eval, null, '1')",
  "Object.assign({}, { e: eval }).e('1')",
  "globalThis[['doc', 'ument'].join('')]",
  "const box = { inner: { e: eval } }; box.inner.e('1')",
  "const a = { g: globalThis }; const b = { ...a }; export const x = b.g['document']",
  // P71.2.2-M-I (WU-P71.2.2-04): +5 blocked expression-SSOT spread/assign/destructure cases
  "const a = { e: eval }; const b = { ...Object.assign({}, a) }; b.e('1');",
  "const a = { e: eval }; const b = { ...Object.assign({}, Object.assign({}, a)) }; b.e('1');",
  "const bag = { e: eval }; const { e } = bag; e('1');",
  "const { e } = Object.assign({}, { e: eval }); e('1');",
  "const { g } = Object.assign({}, { g: globalThis }); export const d = g.document;",
  // P71.3-M-I (WU-P71.3-07): +10 blocked import-equals/HOF/string-dataflow cases
  'import comp = require("../components/layout/frame.element");',
  "const arr = [globalThis]; arr.map((x = globalThis.document) => x);",
  "const arr = [1]; arr.forEach(function () { void this.navigator; }, globalThis);",
  "const arr = [1]; arr.reduce((acc, x) => acc.document, globalThis);",
  "const arr = [globalThis]; arr.map(({ g }) => g.navigator);",
  'let k = "doc" + "ument"; globalThis[k];',
  'export const d = globalThis[cond ? "doc" + "ument" : "navigator"];',
  'const p = ["doc", "ument"]; export const d = globalThis[p.join("")];',
  "const box = { g: globalThis }; for (const g of Object.values(box)) { void g.document; }",
  'const arr = [globalThis]; let g: any; [g] = arr; export const u = (() => import.meta)().resolve("../utils/css-color"); export const d = g.document;',
  // P71.3.1-M-I (WU-P71.3.1-03): +2 blocked ARRAY_HOF receiver-expression bypass cases
  // P72-M-I (WU-P72-12): String.fromCharCode folding & class extends Function
  "export const d = globalThis[String.fromCharCode(100, 111, 99, 117, 109, 101, 110, 116)];",
  "export class Evil extends Function {}",
  // P72.1-M-I (WU-P72.1-07): +2 String.fromCharCode const-fold & apply bypass cases
  "const c = 100; export const d = globalThis[String.fromCharCode(c, 111, 99, 117, 109, 101, 110, 116)];",
  "export const d = globalThis[String.fromCharCode.apply(null, [100, 111, 99, 117, 109, 101, 110, 116])];",
  'declare function getArr(a: any): any[]; getArr(globalThis.document).forEach((x) => 1, globalThis);',
  '(globalThis.document, [1]).reduce((acc, x) => 1, globalThis);',
  // P72 (P2C-06): +5 blocked DOM helper & utils barrel imports
  'import { resolveDomSurfacePaint } from "@/utils/dom-paint-applier"; void resolveDomSurfacePaint;',
  'import { renderFootnoteAreasToDom } from "../utils/note-band-dom"; void renderFootnoteAreasToDom;',
  'import { routeNoteBandClick } from "@/utils/note-band-routing"; void routeNoteBandClick;',
  'import { genUUID } from "@/utils"; void genUUID;',
  'import { genUUID } from "../utils/index"; void genUUID;',
  // P74 (P2C-02): +7 Promise callback taint, rest destructuring, and non-binding this[...] bypass cases
  'export const p = Promise.resolve(globalThis).then((v) => v.document);',
  'export const p = Promise.all([globalThis]).then(([v]) => v.document);',
  'const { ...rest } = globalThis; export const d = rest.document;',
  'export class A { m() { return this["doc" + "ument"]; } }',
  'export class B { m(k: string) { return this[k]; } }',
  'export class C { m() { const f = () => this.document; return f(); } }',
  'export class D { m() { return this[["doc", "ument"].join("")]; } }',
  // P75 (WU-P75-20): matchMedia 글로벌 참조 차단
  "export const mq = matchMedia('(prefers-color-scheme: dark)');",
  "export const mq2 = globalThis.matchMedia('(min-width: 100px)');",
];
for (const snippet of mustFail) {
  const res = runCheck(snippet);
  assert.equal(res.ok, false, `Expected violation for: ${snippet}`);
  assert.equal(res.status, 1, `Expected exit status 1 for: ${snippet} (got ${res.status}: ${res.stderr})`);
  assert.match(res.stderr, /FAIL: src\/engine\/ 에서 DOM 참조/, `Expected violation stderr for: ${snippet}`);
}

// P63.1-M-F + P63.2-M-A + P64-M-E + P65-M-G + P66-M-E + P67-M-F + P68-M-G + P69..P71.3.1: Allowed cases (56 total, 0 false positives)
const mustPass = [
  "export type DocMap = { document: number };",
  "export const obj = { document: 1 };",
  "export const ok = (s: string) => !/foo/.test(s);",
  "export const ratio = (a: number, b: number) => a / b;",
  "export const xs = (data: { items?: number[] }) => data?.items;",
  "export const pick = (res: { document: number }) => { const { document: d } = res; return d; };",
  "export const assign = (res: { document: number }) => { let d = 0; ({ document: d } = res); return d; };",
  "export const fromObj = (obj: { Image: string }) => obj.Image;",
  "const g = globalThis as { __filename?: string }; export const f = g.__filename;",
  'export const c = typeof globalThis !== "undefined" ? (globalThis as { crypto?: unknown }).crypto : undefined;',
  "export const fn = (location: string) => location.trim();",
  "export interface IndexLocation { location: number; range: string; }",
  "export const pickCfg = (cfg: { history: number[]; screen: number }) => cfg.history.length + cfg.screen;",
  "export function a() { const g = globalThis; void g; } export function b(g: { document: number }) { return g.document; }",
  "const g = globalThis; export function b(g: { document: number }) { return g.document; }",
  "class Image {} export const img = new Image();",
  'export const r = (localObj: Record<string, unknown>) => Reflect.get(localObj, "document");',
  "export const ok1 = (localObj: { document: number }) => { const { g } = { g: localObj }; return g.document; };",
  "export const ok2 = (localObj: { document: number }) => { for (const g of [localObj]) { void g.document; } };",
  'export const ok3 = (localObj: Record<string, unknown>) => Reflect["get"](localObj, "document");',
  "export const ok4 = (localObj: { document: number }) => { const { a: { g } } = { a: { g: localObj } }; return g.document; };",
  "export const ok5 = (localObj: { document: number }) => { const [[g]] = [[localObj]]; return g.document; };",
  "export const ok6 = (localObj: { document: number }) => { const { document: d } = { ...localObj }; return d; };",
  "export const ok7 = (localObj: { document: number }) => { const { g = localObj } = {} as { g?: { document: number } }; return g.document; };",
  "export function ok8(g: { document: number } = { document: 1 }) { return g.document; }",
  'const k = "label"; export const ok9 = (obj: Record<string, string>) => obj[k];',
  'export const ok10 = (localObj: Record<string, unknown>) => Object.getOwnPropertyDescriptor(localObj, "document");',
  "export const ok11 = (localObj: { a: number }) => Object.values(localObj);",
  "export const ok12 = () => Object.values({ a: 1 });",
  "export const ok13 = (obj: Record<string, number>) => Object.entries(obj);",
  // P69-M-H (WU-P69-09): +3 allowed AST symmetry cases
  "const O = Object; export const ok14 = (obj: { a: number }) => O.values(obj);",
  "export const ok15 = (obj: { a: number }) => Object.freeze(obj);",
  'export const ok16 = () => { const o: Record<string, number> = {}; Object.defineProperty(o, "a", { value: 1 }); return o.a; };',
  // P69.1-M-D (WU-P69.1-04): +3 allowed safe literal descriptor cases
  "const o = Object.create(null, { x: { value: 42 } }); export const n = o.x;",
  "const o: Record<string, unknown> = {}; Object.defineProperties(o, { x: { get() { return 123; } } }); export const n = o.x;",
  "const o: Record<string, unknown> = {}; Reflect.defineProperty(o, 'x', { get() { return 'safe'; } }); export const s = o.x;",
  // P69.2-M-D (WU-P69.2-02): +4 allowed safe descriptor/fn-ref cases
  "const desc = { value: 42 }; const o: any = {}; Object.defineProperty(o, 'x', desc); export const n = o.x;",
  "const props = { x: { get() { return 'safe'; } } }; const o: any = Object.create(null, props); export const s = o.x;",
  "const get = () => 123; const o: any = {}; Object.defineProperty(o, 'x', { get }); export const n = o.x;",
  "const inner = { x: { value: true } }; const o: any = {}; Object.defineProperties(o, { ...inner }); export const b = o.x;",
  // P70-M-H (WU-P70-09): +5 allowed counter-cases (0 false positives)
  "export const n = (obj: object) => obj.constructor.name;",
  "const nums = [1, 2, 3]; export function sum() { let s = 0; for (const n of nums) s += n; return s; }",
  "export const p = new Proxy({ a: 1 }, { get: (t, k) => (t as Record<PropertyKey, unknown>)[k] });",
  "import type { FrameData } from '../components/layout/frame.element'; export type F = FrameData;",
  "import { clampTintPercent } from './tint'; export const t = clampTintPercent(50);",
  // P71-M-I (WU-P71-11): +1 allowed case (image-decoder.ts:57 g.require('pngjs'))
  "const g = globalThis as { require?: (id: string) => unknown }; export const png = g.require?.('pngjs');",
  // P71.2-M-I (WU-P71.2-07): FP-03 receiver-aware .constructor (user object method call)
  "export const m = (obj: { constructor: () => number }) => obj.constructor();",
  // P71.2.1-M-I (WU-P71.2.1-06): FP-03 safe this.constructor clone pattern
  "export class Widget { clone(): Widget { return new (this.constructor as any)(); } }",
  // P71.2.2-M-I (WU-P71.2.2-04): +3 allowed spread/Object.assign/DAG counter-cases
  "const a = { x: 1 }; const b = { ...Object.assign({}, a) }; export const n = b.x;",
  "const a = { x: 1 }; const b = { ...a, x: 2, ...a }; export const n = b.x;",
  "const { x } = Object.assign({}, { x: 1 }); export const n = x;",
  // P71.3-M-I (WU-P71.3-07): +4 allowed items/type-key/object-key/string-reassignment counter-cases
  "export const n = (x: { items?: number[] }) => x.items;",
  "type MyEl = { Element: string };",
  "export const o = { offsetWidth: 10 };",
  'let k = "doc" + "ument"; k = "safe"; export const d = globalThis[k];',
  // P71.3.1-M-I (WU-P71.3.1-03): +1 allowed callback-parameter shadowing counter-case
  "const x = { navigator: 1 }; const arr = [globalThis]; arr.forEach((x) => 1, x.navigator);",
  // P72-M-I (WU-P72-12): +2 allowed counter-cases
  "export const s = String.fromCharCode(65);",
  "class Base {} export class Sub extends Base {}",
  // P72.1-M-I (WU-P72.1-07): +1 allowed counter-case
  "export const s = String.fromCharCode(65, 66);",
  // P75 (WU-P75-20) allowed: matchMedia 파라미터 섀도잉
  "export const mq = (matchMedia: (q: string) => unknown) => matchMedia('x');",
];
for (const snippet of mustPass) {
  const res = runCheck(snippet);
  assert.equal(res.ok, true, `Unexpected violation for: ${snippet}\n${res.stderr}`);
}

// P75 (WU-P75-20): `.mts`/`.tsx` 수집 — DOM 참조가 비-`.ts` 확장자에서도 감지된다
for (const ext of ['.mts', '.tsx']) {
  const res = runCheckFile(`probe${ext}`, 'export const d = globalThis["document"];');
  assert.equal(res.ok, false, `Expected violation in ${ext} file`);
  assert.equal(res.status, 1, `Expected exit status 1 in ${ext} file (got ${res.status})`);
}

console.log(`✓ verify-engine-dom-free.test.mjs PASS (${mustFail.length} blocked, ${mustPass.length} allowed)`);
