#!/usr/bin/env node
/**
 * 차세대 레이아웃 SSOT 정적 감시 게이트 (S-9, S-11a, S-12).
 *
 * - S-9:   `FontLoader.getInstance()` 직호출/브래킷/import 별칭 차단
 * - S-11a: 숫자 리터럴 `25.4` 하드코딩 차단 (`constants/defaults.ts` 제외)
 * - S-12:  `closest('x-layout-document')` 재도입 차단 (`utils/host-context.ts` 제외)
 *
 * @file scripts/verify-layout-ssot.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ts,
  collectTs,
  unwrapExpression,
  createStaticStringFolder,
  collectBindingNames,
  isScopeNode,
  populateScopeBindings,
} from './lib/ast-helpers.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(process.argv[2] ?? join(__dirname, '..', 'src'));

const S9_ALLOWLIST = new Set([
  'utils/host-context.ts',
  'resource/font-loader.ts',
  'components/layout/p72-runtime-contract-probe.ts',
]);
const S11A_ALLOWLIST = new Set(['constants/defaults.ts']);
const S12_ALLOWLIST = new Set(['utils/host-context.ts']);

function isTestFile(rel) {
  return /\.(test|spec)\.[cm]?tsx?$/.test(rel) || rel.includes('/__tests__/') || rel.startsWith('__tests__/');
}

const violations = [];

function scanFile(file, rel) {
  const source = readFileSync(file, 'utf8');
  const scriptKind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind);

  const scopeStack = [];
  const scopeByNode = new WeakMap();

  const makeScope = (bindings) => ({
    bindings,
    stringConsts: new Map(),
    stringArrayConsts: new Map(),
    numericConsts: new Map(),
    localAliases: new Map(),
  });

  const lookupAlias = (name) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      const scope = scopeStack[i];
      if (scope.localAliases.has(name)) return scope.localAliases.get(name);
      if (scope.bindings.has(name)) return undefined;
    }
    return undefined;
  };

  const fold = createStaticStringFolder(scopeStack);

  const extractMemberName = (expr) => {
    const u = unwrapExpression(expr);
    if (!u) return undefined;
    if (ts.isPropertyAccessExpression(u)) return u.name.text;
    if (ts.isElementAccessExpression(u)) return fold(u.argumentExpression);
    return undefined;
  };

  const collectMeta = (node) => {
    if (isScopeNode(node)) {
      const scope = makeScope(new Set());
      populateScopeBindings(node, scope.bindings);
      scopeByNode.set(node, scope);
      scopeStack.push(scope);
    }

    const topScope = scopeStack[scopeStack.length - 1];
    if (topScope) {
      if (ts.isImportDeclaration(node) && node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)) {
        for (const spec of node.importClause.namedBindings.elements) {
          const importedName = (spec.propertyName ?? spec.name).text;
          if (importedName === 'FontLoader') {
            topScope.localAliases.set(spec.name.text, 'FontLoader');
          }
        }
      }

      if (ts.isVariableDeclaration(node) && node.initializer) {
        const init = unwrapExpression(node.initializer);
        if (ts.isIdentifier(node.name)) {
          const name = node.name.text;
          if (ts.isVariableDeclarationList(node.parent) && (node.parent.flags & ts.NodeFlags.Const) !== 0) {
            const s = fold(init);
            if (s !== undefined) topScope.stringConsts.set(name, s);
          }
          const memberName = extractMemberName(init);
          const recv =
            init && (ts.isPropertyAccessExpression(init) || ts.isElementAccessExpression(init))
              ? unwrapExpression(init.expression)
              : undefined;
          if (
            recv &&
            ts.isIdentifier(recv) &&
            (lookupAlias(recv.text) ?? recv.text) === 'FontLoader' &&
            memberName === 'getInstance'
          ) {
            topScope.localAliases.set(name, 'FontLoader.getInstance');
          } else if (ts.isIdentifier(init) && lookupAlias(init.text)) {
            topScope.localAliases.set(name, lookupAlias(init.text));
          }
        } else if (ts.isObjectBindingPattern(node.name)) {
          collectBindingNames(node.name, topScope.bindings);
          const recvIdent = init && ts.isIdentifier(init) ? init.text : undefined;
          const isFontLoader =
            recvIdent !== undefined && (lookupAlias(recvIdent) ?? recvIdent) === 'FontLoader';
          if (isFontLoader) {
            for (const el of node.name.elements) {
              if (!ts.isIdentifier(el.name)) continue;
              const propName = el.propertyName
                ? ts.isIdentifier(el.propertyName) || ts.isStringLiteral(el.propertyName)
                  ? el.propertyName.text
                  : ts.isComputedPropertyName(el.propertyName)
                    ? fold(el.propertyName.expression)
                    : undefined
                : el.name.text;
              if (propName === 'getInstance') {
                topScope.localAliases.set(el.name.text, 'FontLoader.getInstance');
              }
            }
          }
        }
      }
    }

    ts.forEachChild(node, collectMeta);
    if (isScopeNode(node)) scopeStack.pop();
  };

  collectMeta(sf);

  const visit = (node) => {
    if (isScopeNode(node)) {
      scopeStack.push(scopeByNode.get(node));
    }

    // S-9: FontLoader.getInstance() 직호출 차단
    if (!S9_ALLOWLIST.has(rel) && ts.isCallExpression(node)) {
      const callee = unwrapExpression(node.expression);
      const isDirectS9 =
        (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) &&
        extractMemberName(callee) === 'getInstance' &&
        ts.isIdentifier(unwrapExpression(callee.expression)) &&
        (lookupAlias(unwrapExpression(callee.expression).text) ??
          unwrapExpression(callee.expression).text) === 'FontLoader';
      const isAliasedS9 =
        ts.isIdentifier(callee) && lookupAlias(callee.text) === 'FontLoader.getInstance';
      if (isDirectS9 || isAliasedS9) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        violations.push(`S-9 ${rel}:${line} — FontLoader.getInstance() 직접 호출 금지 (host-context.ts 경유 필수)`);
      }
    }

    // S-11a: 하드코딩 숫자 리터럴 25.4 차단
    if (!S11A_ALLOWLIST.has(rel) && ts.isNumericLiteral(node) && Number(node.text) === 25.4) {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      violations.push(`S-11a ${rel}:${line} — 하드코딩 25.4 금지 (MM_PER_INCH 상수 사용 필수)`);
    }

    // S-12: closest('x-layout-document') 차단
    if (!S12_ALLOWLIST.has(rel) && ts.isCallExpression(node) && node.arguments.length >= 1) {
      const callee = unwrapExpression(node.expression);
      if (
        (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) &&
        extractMemberName(callee) === 'closest'
      ) {
        const argStr = fold(node.arguments[0]);
        if (typeof argStr === 'string' && argStr.toLowerCase() === 'x-layout-document') {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          violations.push(`S-12 ${rel}:${line} — closest('x-layout-document') 직접 호출 금지 (findHostDocument 사용 필수)`);
        }
      }
    }

    ts.forEachChild(node, visit);
    if (isScopeNode(node)) scopeStack.pop();
  };

  visit(sf);
}

for (const file of collectTs(ROOT)) {
  const rel = relative(ROOT, file).split(sep).join('/');
  if (isTestFile(rel)) continue;
  scanFile(file, rel);
}

if (violations.length > 0) {
  console.error(`\nFAIL: 레이아웃 공통 SSOT 우회 ${violations.length}건 발견`);
  for (const violation of violations) {
    console.error(`- ${violation}`);
  }
  process.exit(1);
}
console.log('✓ 레이아웃 공통 SSOT 우회 없음 (0 violations, S-9, S-11a, S-12)');
