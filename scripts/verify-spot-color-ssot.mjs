#!/usr/bin/env node
/**
 * 공통 별색 엔진 SSOT 우회 정적 감시 게이트 (S-1..S-4).
 *
 * 비테스트 `src/**\/*.ts`를 TypeScript AST로 스캔하여:
 * - S-1: plate-identity.ts 외부의 `.normalize("NFC")` 호출 차단
 * - S-2: dom-paint-applier.ts 외부의 `data-overprint` set/removeAttribute 직접 호출 차단
 * - S-3: components/edit/noteband-dom의 저수준 오버프린트 판정 직접 호출 차단
 * - S-4: components/edit/utils의 `isZeroInkPrintColorSpec()` 직접 호출 차단
 *
 * 실행:
 *   node scripts/verify-spot-color-ssot.mjs          # 기본: src/ 스캔
 *   node scripts/verify-spot-color-ssot.mjs <root>   # 지정 루트 스캔 (테스트 전용)
 *
 * @file scripts/verify-spot-color-ssot.mjs
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(process.argv[2] ?? join(__dirname, '..', 'src'));
const PLATE_IDENTITY_REL = 'engine/spot-color/plate-identity.ts';
const DOM_PAINT_APPLIER_REL = 'utils/dom-paint-applier.ts';

async function loadTypeScriptParser() {
  try {
    const mod = await import('typescript');
    const ts = mod.default ?? mod;
    if (typeof ts?.createSourceFile === 'function') return ts;
  } catch {
    // fall through to pnpm store lookup
  }
  const searchRoots = [
    join(__dirname, '..', '..', '..', 'node_modules', '.pnpm'),
    join(__dirname, '..', 'node_modules', '.pnpm'),
  ];
  for (const pnpmDir of searchRoots) {
    if (!existsSync(pnpmDir)) continue;
    const dirs = readdirSync(pnpmDir)
      .filter((name) => name.startsWith('typescript@'))
      .sort()
      .reverse();
    for (const name of dirs) {
      const candidate = join(pnpmDir, name, 'node_modules', 'typescript', 'lib', 'typescript.js');
      if (!existsSync(candidate)) continue;
      const mod = await import(pathToFileURL(candidate).href);
      const ts = mod.default ?? mod;
      if (typeof ts?.createSourceFile === 'function') return ts;
    }
  }
  throw new Error('Could not locate a TypeScript package exporting createSourceFile().');
}

function collectTs(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) collectTs(p, out);
    else if (extname(p) === '.ts') out.push(p);
  }
  return out;
}

function isTestFile(rel) {
  return /\.(test|spec)\.ts$/.test(rel) || rel.includes('/__tests__/') || rel.startsWith('__tests__/');
}

function isS2Scope(rel) {
  if (rel === DOM_PAINT_APPLIER_REL) return false;
  return rel.startsWith('components/') || rel.startsWith('edit/') || rel.startsWith('utils/');
}

function isS3Scope(rel) {
  return (
    rel.startsWith('components/') ||
    rel.startsWith('edit/') ||
    rel === 'utils/note-band-dom.ts'
  );
}

function isS4Scope(rel) {
  return rel.startsWith('components/') || rel.startsWith('edit/') || rel.startsWith('utils/');
}

const ts = await loadTypeScriptParser();
const violations = [];

function firstStringLiteral(node) {
  if (!node || node.arguments.length === 0) return undefined;
  const first = node.arguments[0];
  if (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first)) return first.text;
  return undefined;
}

function calleeName(expr) {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  return undefined;
}

function scanFile(file, rel) {
  const source = readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      const methodName = ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
      const arg0 = firstStringLiteral(node);

      if (
        methodName === 'normalize' &&
        arg0 === 'NFC' &&
        rel !== PLATE_IDENTITY_REL
      ) {
        violations.push(`S-1 ${rel}:${line} — plate-identity.ts 외부 .normalize("NFC") 호출`);
      }

      if (
        (methodName === 'setAttribute' || methodName === 'removeAttribute') &&
        arg0 === 'data-overprint' &&
        isS2Scope(rel)
      ) {
        violations.push(`S-2 ${rel}:${line} — dom-paint-applier.ts 외부 ${methodName}("data-overprint") 직접 호출`);
      }

      if (isS3Scope(rel)) {
        const calledName = calleeName(callee);
        if (calledName === 'isVisibleColorOverprint' || calledName === 'isTextFillOverprintActive') {
          violations.push(`S-3 ${rel}:${line} — 저수준 오버프린트 판정 ${calledName}() 직접 호출`);
        }
      }

      if (isS4Scope(rel)) {
        const calledName = calleeName(callee);
        if (calledName === 'isZeroInkPrintColorSpec') {
          violations.push(`S-4 ${rel}:${line} — 저수준 0-ink 판정 isZeroInkPrintColorSpec() 직접 호출`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
}

for (const file of collectTs(ROOT)) {
  const rel = relative(ROOT, file).split(sep).join('/');
  if (isTestFile(rel)) continue;
  scanFile(file, rel);
}

if (violations.length > 0) {
  console.error(`\nFAIL: 공통 별색 엔진 SSOT 우회 ${violations.length}건 발견`);
  for (const violation of violations) {
    console.error(`- ${violation}`);
  }
  process.exit(1);
}
console.log('✓ 공통 별색 엔진 SSOT 우회 없음 (S-1..S-4)');
