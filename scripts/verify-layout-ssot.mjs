#!/usr/bin/env node
/**
 * 차세대 레이아웃 SSOT 정적 감시 게이트 (S-9, S-11a, S-12).
 *
 * - S-9:   `FontLoader.getInstance()` 직호출/브래킷/import 별칭/네임스페이스/call·apply·bind/Reflect.apply 차단
 * - S-11a: 숫자 리터럴 `25.4` 및 `Number("25.4")` / `parseFloat("25.4")` 하드코딩 차단 (`constants/defaults.ts` 제외)
 * - S-12:  `closest('x-layout-document')` 재도입 차단 (`String.raw`/`.call`/`.apply`/구조분해/삼항 포함, `utils/host-context.ts` 제외)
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
const FN_INVOKE_METHODS = new Set(['call', 'apply', 'bind']);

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
    fontLoaderNamespaces: new Set(),
    fontLoaderCtorAliases: new Set(),
    closestAliases: new Set(),
  });

  const lookupAlias = (name) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      const scope = scopeStack[i];
      if (scope.localAliases.has(name)) return scope.localAliases.get(name);
      if (scope.bindings.has(name)) return undefined;
    }
    return undefined;
  };
  const hasInSet = (field, name) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      const scope = scopeStack[i];
      if (scope[field].has(name)) return true;
      if (scope.bindings.has(name)) return false;
    }
    return false;
  };
  const isUnshadowedGlobal = (name) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      if (scopeStack[i].bindings.has(name)) return false;
    }
    return true;
  };

  const baseFold = createStaticStringFolder(scopeStack);
  const fold = (expr, depth = 0) => {
    if (!expr || depth > 16) return undefined;
    const direct = baseFold(expr, depth);
    if (direct !== undefined) return direct;
    const u = unwrapExpression(expr);
    if (u && ts.isTaggedTemplateExpression(u)) {
      const tag = unwrapExpression(u.tag);
      if (
        ts.isPropertyAccessExpression(tag) &&
        tag.name.text === 'raw' &&
        isUnshadowedGlobal('String') &&
        ts.isIdentifier(unwrapExpression(tag.expression)) &&
        unwrapExpression(tag.expression).text === 'String'
      ) {
        const tpl = u.template;
        if (ts.isNoSubstitutionTemplateLiteral(tpl)) return tpl.rawText ?? tpl.text;
        if (ts.isTemplateExpression(tpl)) {
          let out = tpl.head.rawText ?? tpl.head.text;
          for (const span of tpl.templateSpans) {
            const part = fold(span.expression, depth + 1);
            if (part === undefined) return undefined;
            out += part + (span.literal.rawText ?? span.literal.text);
          }
          return out;
        }
      }
    }
    return undefined;
  };

  const extractStaticStringCandidates = (expr, depth = 0) => {
    if (!expr || depth > 16) return [];
    const u = unwrapExpression(expr);
    if (!u) return [];
    if (ts.isConditionalExpression(u)) {
      return [
        ...extractStaticStringCandidates(u.whenTrue, depth + 1),
        ...extractStaticStringCandidates(u.whenFalse, depth + 1),
      ];
    }
    if (
      ts.isBinaryExpression(u) &&
      (u.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        u.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    ) {
      return [
        ...extractStaticStringCandidates(u.left, depth + 1),
        ...extractStaticStringCandidates(u.right, depth + 1),
      ];
    }
    const v = fold(expr, depth + 1);
    return v !== undefined ? [v] : [];
  };

  const extractMemberName = (expr) => {
    const u = unwrapExpression(expr);
    if (!u) return undefined;
    if (ts.isPropertyAccessExpression(u)) return u.name.text;
    if (ts.isElementAccessExpression(u)) return fold(u.argumentExpression);
    return undefined;
  };

  const isFontLoaderCtorExpr = (expr) => {
    const u = unwrapExpression(expr);
    if (!u) return false;
    if (ts.isIdentifier(u)) {
      return u.text === 'FontLoader' || hasInSet('fontLoaderCtorAliases', u.text) || lookupAlias(u.text) === 'FontLoader';
    }
    if (ts.isPropertyAccessExpression(u) || ts.isElementAccessExpression(u)) {
      const recv = unwrapExpression(u.expression);
      return (
        ts.isIdentifier(recv) &&
        hasInSet('fontLoaderNamespaces', recv.text) &&
        extractMemberName(u) === 'FontLoader'
      );
    }
    return false;
  };

  const isFontLoaderGetInstanceRef = (expr, depth = 0) => {
    if (!expr || depth > 8) return false;
    const u = unwrapExpression(expr);
    if (!u) return false;
    if (ts.isConditionalExpression(u)) {
      return isFontLoaderGetInstanceRef(u.whenTrue, depth + 1) || isFontLoaderGetInstanceRef(u.whenFalse, depth + 1);
    }
    if (ts.isIdentifier(u)) return lookupAlias(u.text) === 'FontLoader.getInstance';
    if (ts.isPropertyAccessExpression(u) || ts.isElementAccessExpression(u)) {
      return extractMemberName(u) === 'getInstance' && isFontLoaderCtorExpr(u.expression);
    }
    return false;
  };

  const isClosestRef = (expr) => {
    const u = unwrapExpression(expr);
    if (!u) return false;
    if (ts.isIdentifier(u)) return hasInSet('closestAliases', u.text);
    if (ts.isPropertyAccessExpression(u) || ts.isElementAccessExpression(u)) {
      return extractMemberName(u) === 'closest';
    }
    return false;
  };

  const isReflectApplyCall = (callee) => {
    const u = unwrapExpression(callee);
    if (!u || !(ts.isPropertyAccessExpression(u) || ts.isElementAccessExpression(u))) return false;
    const recv = unwrapExpression(u.expression);
    return (
      ts.isIdentifier(recv) &&
      recv.text === 'Reflect' &&
      isUnshadowedGlobal('Reflect') &&
      extractMemberName(u) === 'apply'
    );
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
      if (ts.isImportDeclaration(node) && node.importClause?.namedBindings) {
        if (ts.isNamedImports(node.importClause.namedBindings)) {
          for (const spec of node.importClause.namedBindings.elements) {
            const importedName = (spec.propertyName ?? spec.name).text;
            if (importedName === 'FontLoader') {
              topScope.localAliases.set(spec.name.text, 'FontLoader');
              topScope.fontLoaderCtorAliases.add(spec.name.text);
            }
          }
        } else if (ts.isNamespaceImport(node.importClause.namedBindings)) {
          topScope.fontLoaderNamespaces.add(node.importClause.namedBindings.name.text);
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
          if (isFontLoaderCtorExpr(init)) {
            topScope.fontLoaderCtorAliases.add(name);
          } else if (isFontLoaderGetInstanceRef(init)) {
            topScope.localAliases.set(name, 'FontLoader.getInstance');
          } else if (ts.isIdentifier(init) && lookupAlias(init.text)) {
            topScope.localAliases.set(name, lookupAlias(init.text));
          }
        } else if (ts.isObjectBindingPattern(node.name)) {
          collectBindingNames(node.name, topScope.bindings);
          const isFL = isFontLoaderCtorExpr(init);
          for (const el of node.name.elements) {
            if (!ts.isIdentifier(el.name)) continue;
            const propName = el.propertyName
              ? ts.isIdentifier(el.propertyName) || ts.isStringLiteral(el.propertyName)
                ? el.propertyName.text
                : ts.isComputedPropertyName(el.propertyName)
                  ? fold(el.propertyName.expression)
                  : undefined
              : el.name.text;
            if (isFL && propName === 'getInstance') {
              topScope.localAliases.set(el.name.text, 'FontLoader.getInstance');
            }
            if (propName === 'closest') {
              topScope.closestAliases.add(el.name.text);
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

    // S-9: FontLoader.getInstance() 직호출 및 우회 차단
    if (!S9_ALLOWLIST.has(rel) && ts.isCallExpression(node)) {
      const callee = unwrapExpression(node.expression);
      const isDirectS9 = isFontLoaderGetInstanceRef(callee);
      const isFnMethodS9 =
        (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) &&
        FN_INVOKE_METHODS.has(extractMemberName(callee)) &&
        isFontLoaderGetInstanceRef(callee.expression);
      const isReflectS9 =
        isReflectApplyCall(callee) &&
        node.arguments.length >= 1 &&
        isFontLoaderGetInstanceRef(node.arguments[0]);
      if (isDirectS9 || isFnMethodS9 || isReflectS9) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        violations.push(`S-9 ${rel}:${line} — FontLoader.getInstance() 직접 호출 금지 (host-context.ts 경유 필수)`);
      }
    }

    // S-11a: 하드코딩 숫자 리터럴 25.4 및 Number("25.4") / parseFloat("25.4") 차단
    if (!S11A_ALLOWLIST.has(rel)) {
      if (ts.isNumericLiteral(node) && Number(node.text) === 25.4) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        violations.push(`S-11a ${rel}:${line} — 하드코딩 25.4 금지 (MM_PER_INCH 상수 사용 필수)`);
      } else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
        const callee = unwrapExpression(node.expression);
        if (
          ts.isIdentifier(callee) &&
          (callee.text === 'Number' || callee.text === 'parseFloat') &&
          isUnshadowedGlobal(callee.text)
        ) {
          const candidates = extractStaticStringCandidates(node.arguments[0]);
          if (candidates.some((s) => Number(s) === 25.4)) {
            const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
            violations.push(`S-11a ${rel}:${line} — ${callee.text}("25.4") 하드코딩 금지 (MM_PER_INCH 상수 사용 필수)`);
          }
        }
      }
    }

    // S-12: closest('x-layout-document') 차단 (.call/.apply/구조분해/String.raw/삼항 포함)
    if (!S12_ALLOWLIST.has(rel) && ts.isCallExpression(node) && node.arguments.length >= 1) {
      const callee = unwrapExpression(node.expression);
      let selectorArgs = null;
      if (isClosestRef(callee)) {
        selectorArgs = [node.arguments[0]];
      } else if (
        (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) &&
        FN_INVOKE_METHODS.has(extractMemberName(callee)) &&
        isClosestRef(callee.expression)
      ) {
        const m = extractMemberName(callee);
        if (m === 'apply' && node.arguments.length >= 2) {
          const arrArg = unwrapExpression(node.arguments[1]);
          if (ts.isArrayLiteralExpression(arrArg) && arrArg.elements.length >= 1) {
            selectorArgs = [arrArg.elements[0]];
          }
        } else if (node.arguments.length >= 2) {
          selectorArgs = [node.arguments[1]];
        }
      } else if (isReflectApplyCall(callee) && node.arguments.length >= 3 && isClosestRef(node.arguments[0])) {
        const arrArg = unwrapExpression(node.arguments[2]);
        if (ts.isArrayLiteralExpression(arrArg) && arrArg.elements.length >= 1) {
          selectorArgs = [arrArg.elements[0]];
        }
      }
      if (selectorArgs) {
        const hasDocSelector = selectorArgs.some((arg) =>
          extractStaticStringCandidates(arg).some((s) => s.toLowerCase() === 'x-layout-document'),
        );
        if (hasDocSelector) {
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
