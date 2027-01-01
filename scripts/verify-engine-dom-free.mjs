#!/usr/bin/env node
/**
 * 엔진 계층 DOM 참조 정적 감시 (엔진 우선 원칙 §3.0 규칙 1) — TypeScript Compiler AST 기반.
 *
 * `src/engine/` 내 소스가 DOM API/요소를 참조하지 않는지 AST 수준으로 **정적으로** 검사한다.
 * 정규식·문자 스캐너 우회(정규식 리터럴 내 `/*`, `globalThis[("document")]`, 삼항, 후위 `!` 등)를
 * 구조적으로 차단한다.
 *
 * 실행:
 *   node scripts/verify-engine-dom-free.mjs           # 기본: src/engine/ 전수 스캔
 *   node scripts/verify-engine-dom-free.mjs <dir>     # 지정 디렉터리 스캔 (테스트 전용)
 *
 * @file scripts/verify-engine-dom-free.mjs
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(process.argv[2] ?? join(__dirname, '..', 'src', 'engine'));

/**
 * TypeScript Compiler AST 파서를 로드한다.
 * - `typescript` 패키지가 `createSourceFile`을 제공하면(TS 5.x/6.x) 직접 사용한다.
 * - 워크스페이스 기본이 TS 7.x 네이티브 바이너리(JS AST API 미포함)인 경우,
 *   모노레포 `node_modules/.pnpm/typescript@*` 내 JS 컴파일러(최신 버전 우선)를 폴백으로 사용한다.
 */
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

const FORBIDDEN_REFERENCE_GLOBALS = new Set([
  'window',
  'document',
  'navigator',
  'location',
  'screen',
  'history',
  'Image',
  'Range',
]);
const FORBIDDEN_GLOBAL_OBJECT_BASES = new Set(['globalThis', 'self', 'global']);
const FORBIDDEN_MEMBER_ACCESS_BASES = new Set([
  'window',
  'document',
  'navigator',
  'location',
  'screen',
  'history',
]);
const FORBIDDEN_IDENTIFIERS = new Set([
  'customElements',
  'getSelection',
  'localStorage',
  'sessionStorage',
  'HTMLElement',
  'HTMLCanvasElement',
  'HTMLImageElement',
  'HTMLDivElement',
  'SVGElement',
  'HTMLOrSVGElement',
  'HTMLElementTagNameMap',
  'Element',
  'querySelector',
  'querySelectorAll',
  'getAttribute',
  'setAttribute',
  'getBoundingClientRect',
  'addEventListener',
  'removeEventListener',
  'dispatchEvent',
  'classList',
  'dataset',
  'createElement',
  'createElementNS',
  'getElementById',
  'appendChild',
  'removeChild',
  'insertBefore',
  'replaceChild',
  'innerHTML',
  'innerText',
  'getComputedStyle',
  'shadowRoot',
  'attachShadow',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'localName',
  'offsetWidth',
  'offsetHeight',
  'offsetLeft',
  'offsetTop',
  'clientWidth',
  'clientHeight',
  'scrollWidth',
  'scrollHeight',
  'FontFace',
  'CustomEvent',
  'MouseEvent',
  'KeyboardEvent',
  'PointerEvent',
  '_rawData',
  'OffscreenCanvas',
  'CanvasRenderingContext2D',
  'DOMParser',
  'XMLSerializer',
  'XMLHttpRequest',
  'Path2D',
  'MutationObserver',
  'IntersectionObserver',
  'ResizeObserver',
]);
const FORBIDDEN_GLOBAL_SELF_PROPS = new Set(['globalThis', 'self', 'global', 'window']);
const FORBIDDEN_DYNAMIC_EXEC_GLOBALS = new Set(['eval', 'Function']);
const FORBIDDEN_ENGINE_IMPORT_RE = /(?:^|\/)(?:css-color|components|resource)(?:\/|$|\.)/;

function isForbiddenEngineImportSpecifier(spec) {
  if (typeof spec !== 'string') return false;
  const normalized = spec.split(/[?#]/, 1)[0];
  return FORBIDDEN_ENGINE_IMPORT_RE.test(normalized);
}

const FORBIDDEN_GLOBAL_PROPS = new Set([
  ...FORBIDDEN_REFERENCE_GLOBALS,
  ...FORBIDDEN_IDENTIFIERS,
  'eval',
]);

/** 재귀적으로 `.ts` 파일을 수집한다. */
function collectTs(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) collectTs(p, out);
    else if (extname(p) === '.ts') out.push(p);
  }
  return out;
}

const ts = await loadTypeScriptParser();

function unwrapExpression(expr) {
  let current = expr;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function extractStaticString(expr, scopeStack) {
  if (!expr) return undefined;
  const unwrapped = unwrapExpression(expr);
  if (ts.isStringLiteral(unwrapped) || ts.isNoSubstitutionTemplateLiteral(unwrapped)) {
    return unwrapped.text;
  }
  if (ts.isIdentifier(unwrapped) && Array.isArray(scopeStack)) {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      if (scopeStack[i].stringConsts.has(unwrapped.text)) {
        return scopeStack[i].stringConsts.get(unwrapped.text);
      }
      if (scopeStack[i].bindings.has(unwrapped.text)) return undefined;
    }
  }
  if (
    ts.isBinaryExpression(unwrapped) &&
    unwrapped.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    const left = extractStaticString(unwrapped.left, scopeStack);
    const right = extractStaticString(unwrapped.right, scopeStack);
    if (left !== undefined && right !== undefined) return left + right;
  }
  if (ts.isTemplateExpression(unwrapped)) {
    let out = unwrapped.head.text;
    for (const span of unwrapped.templateSpans) {
      const part = extractStaticString(span.expression, scopeStack);
      if (part === undefined) return undefined;
      out += part + span.literal.text;
    }
    return out;
  }
  return undefined;
}

const BUILTIN_GLOBAL_NAMES = new Set(['Object', 'Reflect', 'Proxy']);
const OBJECT_CONTAINER_METHODS = new Set(['assign', 'values', 'entries', 'keys', 'create', 'freeze', 'seal', 'fromEntries']);
const OBJECT_PASSTHROUGH_METHODS = new Set(['freeze', 'seal']);
const OBJECT_DESCRIPTOR_METHODS = new Set(['getOwnPropertyDescriptor', 'getOwnPropertyDescriptors']);
const OBJECT_EXTRACT_METHODS = new Set(['values', 'entries', 'keys']);
const REFLECT_ACCESS_METHODS = new Set(['get', 'getOwnPropertyDescriptor']);
const DEFINE_PROPERTY_METHODS = new Set(['defineProperty']);
const DEFINE_PROPERTIES_METHODS = new Set(['defineProperties']);

function resolveBuiltinName(expr, scopeStack) {
  if (!expr) return null;
  const u = unwrapExpression(expr);
  if (!ts.isIdentifier(u)) return null;
  if (Array.isArray(scopeStack)) {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      if (scopeStack[i].builtinAliases.has(u.text)) {
        return scopeStack[i].builtinAliases.get(u.text);
      }
      if (scopeStack[i].bindings.has(u.text)) return null;
    }
  }
  return BUILTIN_GLOBAL_NAMES.has(u.text) ? u.text : null;
}

function matchStaticMemberCall(callee, objName, methodNames, scopeStack) {
  if (!callee) return null;
  const c = unwrapExpression(callee);
  if (ts.isPropertyAccessExpression(c)) {
    const baseName = resolveBuiltinName(c.expression, scopeStack);
    if (baseName === objName && methodNames.has(c.name.text)) {
      return c.name.text;
    }
    return null;
  }
  if (ts.isElementAccessExpression(c)) {
    const baseName = resolveBuiltinName(c.expression, scopeStack);
    const method = extractStaticString(c.argumentExpression, scopeStack);
    if (baseName === objName && method !== undefined && methodNames.has(method)) {
      return method;
    }
    return null;
  }
  return null;
}

function extractReturnExprsFromBody(body) {
  if (!body) return [];
  if (!ts.isBlock(body)) return [body];
  const out = [];
  const walk = (n) => {
    if (ts.isFunctionLike(n)) return;
    if (ts.isReturnStatement(n) && n.expression) {
      out.push(n.expression);
      return;
    }
    ts.forEachChild(n, walk);
  };
  ts.forEachChild(body, walk);
  return out;
}

function extractGetterReturnExprs(prop) {
  if (!prop) return [];
  if (ts.isGetAccessorDeclaration(prop) || ts.isMethodDeclaration(prop)) {
    return extractReturnExprsFromBody(prop.body);
  }
  if (ts.isPropertyAssignment(prop)) {
    const init = unwrapExpression(prop.initializer);
    if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
      return extractReturnExprsFromBody(init.body);
    }
    return [init];
  }
  if (ts.isShorthandPropertyAssignment(prop)) {
    return [prop.name];
  }
  if (ts.isSpreadAssignment(prop)) {
    return [prop.expression];
  }
  return [];
}

function getObjectLiteralValueExprs(obj) {
  const out = [];
  for (const p of obj.properties) {
    out.push(...extractGetterReturnExprs(p));
  }
  return out;
}

function extractStaticPropertyName(nameNode, scopeStack) {
  if (!nameNode) return undefined;
  if (ts.isIdentifier(nameNode)) return nameNode.text;
  if (ts.isStringLiteral(nameNode) || ts.isNoSubstitutionTemplateLiteral(nameNode)) {
    return nameNode.text;
  }
  if (ts.isComputedPropertyName(nameNode)) {
    return extractStaticString(nameNode.expression, scopeStack);
  }
  return undefined;
}

function isNonReferenceGlobalIdentifier(node) {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isPropertySignature(parent) && parent.name === node) return true;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
  if (ts.isPropertyDeclaration(parent) && parent.name === node) return true;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return true;
  if (ts.isMethodDeclaration(parent) && parent.name === node) return true;
  if (ts.isMethodSignature(parent) && parent.name === node) return true;
  if (ts.isBindingElement(parent) && (parent.propertyName === node || parent.name === node)) return true;
  if (ts.isImportSpecifier(parent) && (parent.propertyName === node || parent.name === node)) return true;
  if (ts.isExportSpecifier(parent) && (parent.propertyName === node || parent.name === node)) return true;
  if (ts.isVariableDeclaration(parent) && parent.name === node) return true;
  if (ts.isParameter(parent) && parent.name === node) return true;
  if (ts.isFunctionDeclaration(parent) && parent.name === node) return true;
  if (ts.isClassDeclaration(parent) && parent.name === node) return true;
  if (ts.isInterfaceDeclaration(parent) && parent.name === node) return true;
  if (ts.isTypeAliasDeclaration(parent) && parent.name === node) return true;
  if (ts.isEnumDeclaration(parent) && parent.name === node) return true;
  if (ts.isTypeParameterDeclaration(parent) && parent.name === node) return true;
  return false;
}

function collectBindingNames(nameNode, targetSet) {
  if (!nameNode) return;
  if (ts.isIdentifier(nameNode)) {
    targetSet.add(nameNode.text);
  } else if (ts.isObjectBindingPattern(nameNode) || ts.isArrayBindingPattern(nameNode)) {
    for (const el of nameNode.elements) {
      if (ts.isBindingElement(el)) collectBindingNames(el.name, targetSet);
    }
  }
}

function isScopeNode(node) {
  return (
    ts.isSourceFile(node) ||
    ts.isBlock(node) ||
    ts.isModuleBlock(node) ||
    ts.isFunctionLike(node) ||
    ts.isForStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isCatchClause(node)
  );
}

function populateScopeBindings(node, scope) {
  if (ts.isSourceFile(node) || ts.isBlock(node) || ts.isModuleBlock(node)) {
    for (const stmt of node.statements) {
      if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          collectBindingNames(decl.name, scope);
        }
      } else if (
        (ts.isFunctionDeclaration(stmt) ||
          ts.isClassDeclaration(stmt) ||
          ts.isInterfaceDeclaration(stmt) ||
          ts.isTypeAliasDeclaration(stmt) ||
          ts.isEnumDeclaration(stmt)) &&
        stmt.name
      ) {
        scope.add(stmt.name.text);
      } else if (ts.isImportDeclaration(stmt) && stmt.importClause) {
        if (stmt.importClause.name) scope.add(stmt.importClause.name.text);
        const nb = stmt.importClause.namedBindings;
        if (nb) {
          if (ts.isNamespaceImport(nb)) scope.add(nb.name.text);
          else if (ts.isNamedImports(nb)) {
            for (const spec of nb.elements) scope.add(spec.name.text);
          }
        }
      }
    }
  } else if (ts.isFunctionLike(node)) {
    if (node.name && ts.isIdentifier(node.name)) scope.add(node.name.text);
    if (node.typeParameters) {
      for (const tp of node.typeParameters) scope.add(tp.name.text);
    }
    for (const param of node.parameters) collectBindingNames(param.name, scope);
  } else if (
    (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
    node.initializer &&
    ts.isVariableDeclarationList(node.initializer)
  ) {
    for (const decl of node.initializer.declarations) {
      collectBindingNames(decl.name, scope);
    }
  } else if (ts.isCatchClause(node) && node.variableDeclaration) {
    collectBindingNames(node.variableDeclaration.name, scope);
  }
}

const files = collectTs(ROOT);
let violations = 0;

for (const file of files) {
  const src = readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const isTestFile = file.endsWith('.test.ts');
  const reportedLines = new Set();

  const report = (node, label) => {
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    const lineNo = line + 1;
    if (reportedLines.has(lineNo)) return;
    reportedLines.add(lineNo);
    violations++;
    const rel = file.replace(ROOT + '/', 'src/engine/');
    const text = node.getText(sf).replace(/\s+/g, ' ').trim();
    console.error(`  ✗ ${rel}:${lineNo} — ${label}  →  ${text}`);
  };

  const scopeStack = [];
  const isLocallyBound = (name) => scopeStack.some((scope) => scope.bindings.has(name));

  const recordGlobalAlias = (name) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      if (scopeStack[i].bindings.has(name)) {
        scopeStack[i].globalAliases.add(name);
        return;
      }
    }
    if (scopeStack.length > 0) {
      scopeStack[scopeStack.length - 1].globalAliases.add(name);
    }
  };

  const recordStringConst = (name, value) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      if (scopeStack[i].bindings.has(name)) {
        scopeStack[i].stringConsts.set(name, value);
        return;
      }
    }
    if (scopeStack.length > 0) {
      scopeStack[scopeStack.length - 1].stringConsts.set(name, value);
    }
  };

  const recordBuiltinAlias = (name, target) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      if (scopeStack[i].bindings.has(name)) {
        scopeStack[i].builtinAliases.set(name, target);
        return;
      }
    }
    if (scopeStack.length > 0) {
      scopeStack[scopeStack.length - 1].builtinAliases.set(name, target);
    }
  };

  const recordFnReturningGlobal = (name, skipTopScope = false) => {
    const startIdx = skipTopScope ? scopeStack.length - 2 : scopeStack.length - 1;
    for (let i = startIdx; i >= 0; i--) {
      if (scopeStack[i].bindings.has(name)) {
        scopeStack[i].fnReturningGlobal.add(name);
        return;
      }
    }
    if (startIdx >= 0) {
      scopeStack[startIdx].fnReturningGlobal.add(name);
    }
  };

  const isFnReturningGlobal = (name) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      const scope = scopeStack[i];
      if (scope.fnReturningGlobal.has(name)) return true;
      if (scope.bindings.has(name)) return false;
    }
    return false;
  };

  const recordObjectLiteralBinding = (name, objNode) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      if (scopeStack[i].bindings.has(name)) {
        scopeStack[i].objectLiteralBindings.set(name, objNode);
        return;
      }
    }
    if (scopeStack.length > 0) {
      scopeStack[scopeStack.length - 1].objectLiteralBindings.set(name, objNode);
    }
  };

  const lookupObjectLiteralBinding = (name) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      const scope = scopeStack[i];
      if (scope.objectLiteralBindings.has(name)) {
        return scope.objectLiteralBindings.get(name);
      }
      if (scope.bindings.has(name)) return undefined;
    }
    return undefined;
  };

  const recordTaintedMember = (objName, propName) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      if (scopeStack[i].bindings.has(objName)) {
        let set = scopeStack[i].taintedMembers.get(objName);
        if (!set) {
          set = new Set();
          scopeStack[i].taintedMembers.set(objName, set);
        }
        set.add(propName);
        return;
      }
    }
    if (scopeStack.length > 0) {
      const top = scopeStack[scopeStack.length - 1];
      let set = top.taintedMembers.get(objName);
      if (!set) {
        set = new Set();
        top.taintedMembers.set(objName, set);
      }
      set.add(propName);
    }
  };

  const isTaintedMember = (objName, propName) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      const scope = scopeStack[i];
      const set = scope.taintedMembers.get(objName);
      if (set && set.has(propName)) return true;
      if (scope.bindings.has(objName)) return false;
    }
    return false;
  };

  const recordTaintedDynamicExec = (name) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      if (scopeStack[i].bindings.has(name)) {
        scopeStack[i].taintedDynamicExecIds.add(name);
        return;
      }
    }
    if (scopeStack.length > 0) {
      scopeStack[scopeStack.length - 1].taintedDynamicExecIds.add(name);
    }
  };

  const isTaintedDynamicExec = (name) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      const scope = scopeStack[i];
      if (scope.taintedDynamicExecIds.has(name)) return true;
      if (scope.bindings.has(name)) return false;
    }
    return FORBIDDEN_DYNAMIC_EXEC_GLOBALS.has(name);
  };

  const ARRAY_HOF_METHODS = new Set([
    'map', 'forEach', 'filter', 'flatMap', 'some', 'every', 'find', 'reduce',
  ]);
  const DYNAMIC_EXEC_WRAPPERS = new Set(['call', 'apply', 'bind']);

  const recordScopedSet = (field, name) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      if (scopeStack[i].bindings.has(name)) {
        scopeStack[i][field].add(name);
        return;
      }
    }
    if (scopeStack.length > 0) scopeStack[scopeStack.length - 1][field].add(name);
  };

  const hasScopedSet = (field, name) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      const scope = scopeStack[i];
      if (scope[field].has(name)) return true;
      if (scope.bindings.has(name)) return false;
    }
    return false;
  };

  const isProcessExpr = (expr) => {
    if (!expr) return false;
    const u = unwrapExpression(expr);
    if (ts.isIdentifier(u)) {
      if (hasScopedSet('taintedProcessIds', u.text)) return true;
      return u.text === 'process' && !isLocallyBound('process');
    }
    if (ts.isPropertyAccessExpression(u)) {
      return isForbiddenGlobalObjectBase(u.expression) && u.name.text === 'process';
    }
    if (ts.isElementAccessExpression(u)) {
      return (
        isForbiddenGlobalObjectBase(u.expression) &&
        extractStaticString(u.argumentExpression, scopeStack) === 'process'
      );
    }
    return false;
  };

  const isReflectGetExpr = (expr) => {
    if (!expr) return false;
    const u = unwrapExpression(expr);
    if (ts.isIdentifier(u)) return hasScopedSet('taintedReflectGetIds', u.text);
    return matchStaticMemberCall(u, 'Reflect', REFLECT_ACCESS_METHODS, scopeStack) !== null;
  };

  const isTaintedDynamicExecExpr = (expr, depth = 0) => {
    if (!expr || depth > 8) return false;
    const u = unwrapExpression(expr);
    if (ts.isBinaryExpression(u) && u.operatorToken.kind === ts.SyntaxKind.CommaToken) {
      return isTaintedDynamicExecExpr(u.right, depth + 1);
    }
    if (ts.isIdentifier(u)) return isTaintedDynamicExec(u.text);
    if (ts.isPropertyAccessExpression(u)) {
      if (u.name.text === 'constructor') return true;
      if (DYNAMIC_EXEC_WRAPPERS.has(u.name.text) && isTaintedDynamicExecExpr(u.expression, depth + 1)) {
        return true;
      }
      if (isForbiddenGlobalObjectBase(u.expression) && FORBIDDEN_DYNAMIC_EXEC_GLOBALS.has(u.name.text)) {
        return true;
      }
      const base = unwrapExpression(u.expression);
      if (ts.isObjectLiteralExpression(base)) {
        const pm = buildObjectLiteralPropMap(base);
        const val = pm.get(u.name.text);
        if (val && isTaintedDynamicExecExpr(val, depth + 1)) return true;
      }
    }
    if (ts.isElementAccessExpression(u)) {
      const key = extractStaticString(u.argumentExpression, scopeStack);
      if (key === 'constructor') return true;
      if (key !== undefined && DYNAMIC_EXEC_WRAPPERS.has(key) && isTaintedDynamicExecExpr(u.expression, depth + 1)) {
        return true;
      }
      if (isForbiddenGlobalObjectBase(u.expression) && key !== undefined && FORBIDDEN_DYNAMIC_EXEC_GLOBALS.has(key)) {
        return true;
      }
      const base = unwrapExpression(u.expression);
      if (ts.isArrayLiteralExpression(base) && key === undefined) {
        const idx = Number(unwrapExpression(u.argumentExpression).getText(sf));
        if (Number.isInteger(idx) && idx >= 0 && idx < base.elements.length) {
          return isTaintedDynamicExecExpr(base.elements[idx], depth + 1);
        }
      }
      if (ts.isObjectLiteralExpression(base) && key !== undefined) {
        const pm = buildObjectLiteralPropMap(base);
        const val = pm.get(key);
        if (val && isTaintedDynamicExecExpr(val, depth + 1)) return true;
      }
    }
    return false;
  };

  const recordTaintedContainer = (name) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      if (scopeStack[i].bindings.has(name)) {
        scopeStack[i].taintedContainers.add(name);
        return;
      }
    }
    if (scopeStack.length > 0) {
      scopeStack[scopeStack.length - 1].taintedContainers.add(name);
    }
  };

  const isTaintedContainer = (name) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      const scope = scopeStack[i];
      if (scope.taintedContainers.has(name)) return true;
      if (scope.bindings.has(name)) return false;
    }
    return false;
  };

  const isProxyReturningGlobal = (newExpr) => {
    if (!ts.isNewExpression(newExpr)) return false;
    if (resolveBuiltinName(newExpr.expression, scopeStack) !== 'Proxy') return false;
    if (!newExpr.arguments || newExpr.arguments.length < 1) return false;
    if (isForbiddenGlobalObjectBase(newExpr.arguments[0])) return true;
    if (newExpr.arguments.length >= 2 && isPropertyDescriptorMapTaintingGlobal(newExpr.arguments[1])) {
      return true;
    }
    if (newExpr.arguments.length >= 2) {
      const handler = unwrapExpression(newExpr.arguments[1]);
      if (ts.isObjectLiteralExpression(handler)) {
        for (const prop of handler.properties) {
          const k = extractStaticPropertyName(prop.name, scopeStack);
          if (k !== 'get') continue;
          if (ts.isPropertyAssignment(prop) && isExprReturningGlobalFn(prop.initializer)) return true;
          for (const ret of extractGetterReturnExprs(prop)) {
            if (containsForbiddenGlobalExpr(ret)) return true;
          }
        }
      }
    }
    return false;
  };

  const isForbiddenGlobalObjectBase = (expr) => {
    if (!expr) return false;
    const u = unwrapExpression(expr);
    if (ts.isIdentifier(u)) {
      for (let i = scopeStack.length - 1; i >= 0; i--) {
        const scope = scopeStack[i];
        if (scope.globalAliases.has(u.text)) return true;
        if (scope.bindings.has(u.text)) return false;
      }
      return FORBIDDEN_GLOBAL_OBJECT_BASES.has(u.text);
    }
    if (ts.isPropertyAccessExpression(u)) {
      const baseExpr = unwrapExpression(u.expression);
      if (ts.isIdentifier(baseExpr) && isTaintedMember(baseExpr.text, u.name.text)) {
        return true;
      }
      return (
        isForbiddenGlobalObjectBase(u.expression) &&
        FORBIDDEN_GLOBAL_OBJECT_BASES.has(u.name.text)
      );
    }
    if (ts.isElementAccessExpression(u)) {
      const baseExpr = unwrapExpression(u.expression);
      const key = extractStaticString(u.argumentExpression, scopeStack);
      if (ts.isIdentifier(baseExpr) && key !== undefined && isTaintedMember(baseExpr.text, key)) {
        return true;
      }
      return (
        isForbiddenGlobalObjectBase(u.expression) &&
        key !== undefined &&
        FORBIDDEN_GLOBAL_OBJECT_BASES.has(key)
      );
    }
    if (ts.isBinaryExpression(u)) {
      const op = u.operatorToken.kind;
      if (
        op === ts.SyntaxKind.BarBarToken ||
        op === ts.SyntaxKind.AmpersandAmpersandToken ||
        op === ts.SyntaxKind.QuestionQuestionToken
      ) {
        return isForbiddenGlobalObjectBase(u.left) || isForbiddenGlobalObjectBase(u.right);
      }
      if (op === ts.SyntaxKind.CommaToken) {
        return isForbiddenGlobalObjectBase(u.right);
      }
    }
    if (ts.isConditionalExpression(u)) {
      return isForbiddenGlobalObjectBase(u.whenTrue) || isForbiddenGlobalObjectBase(u.whenFalse);
    }
    if (ts.isObjectLiteralExpression(u)) {
      return u.properties.some(
        (p) => ts.isSpreadAssignment(p) && isForbiddenGlobalObjectBase(p.expression),
      );
    }
    if (ts.isNewExpression(u)) {
      if (isProxyReturningGlobal(u)) return true;
      return false;
    }
    if (ts.isCallExpression(u)) {
      const callee = unwrapExpression(u.expression);
      if (ts.isIdentifier(callee) && isFnReturningGlobal(callee.text)) {
        return true;
      }
      const assignMethod = matchStaticMemberCall(u.expression, 'Object', new Set(['assign']), scopeStack);
      if (assignMethod !== null) {
        return u.arguments.some((arg) => isForbiddenGlobalObjectBase(arg));
      }
      const createMethod = matchStaticMemberCall(u.expression, 'Object', new Set(['create']), scopeStack);
      if (createMethod !== null && u.arguments.length >= 1) {
        if (isForbiddenGlobalObjectBase(u.arguments[0])) return true;
        if (u.arguments.length >= 2 && isPropertyDescriptorMapTaintingGlobal(u.arguments[1])) return true;
        return false;
      }
      const passMethod = matchStaticMemberCall(u.expression, 'Object', OBJECT_PASSTHROUGH_METHODS, scopeStack);
      if (passMethod !== null && u.arguments.length >= 1) {
        return isForbiddenGlobalObjectBase(u.arguments[0]);
      }
      const fromEntriesMethod = matchStaticMemberCall(u.expression, 'Object', new Set(['fromEntries']), scopeStack);
      if (fromEntriesMethod !== null && u.arguments.length >= 1) {
        return containsForbiddenGlobalExpr(u.arguments[0]);
      }
    }
    return false;
  };

  const containsForbiddenGlobalExpr = (expr) => {
    if (!expr) return false;
    const u = unwrapExpression(expr);
    if (isForbiddenGlobalObjectBase(u)) return true;
    if (ts.isBinaryExpression(u)) {
      const op = u.operatorToken.kind;
      if (
        op === ts.SyntaxKind.BarBarToken ||
        op === ts.SyntaxKind.AmpersandAmpersandToken ||
        op === ts.SyntaxKind.QuestionQuestionToken
      ) {
        return containsForbiddenGlobalExpr(u.left) || containsForbiddenGlobalExpr(u.right);
      }
      if (op === ts.SyntaxKind.CommaToken) {
        return containsForbiddenGlobalExpr(u.right);
      }
    }
    if (ts.isConditionalExpression(u)) {
      return containsForbiddenGlobalExpr(u.whenTrue) || containsForbiddenGlobalExpr(u.whenFalse);
    }
    if (ts.isNewExpression(u)) {
      if (resolveBuiltinName(u.expression, scopeStack) === 'Proxy' && u.arguments && u.arguments.length >= 1) {
        return containsForbiddenGlobalExpr(u.arguments[0]);
      }
      return false;
    }
    if (ts.isObjectLiteralExpression(u)) {
      return getObjectLiteralValueExprs(u).some(containsForbiddenGlobalExpr);
    }
    if (ts.isArrayLiteralExpression(u)) {
      return u.elements.some((el) =>
        containsForbiddenGlobalExpr(ts.isSpreadElement(el) ? el.expression : el),
      );
    }
    if (ts.isCallExpression(u)) {
      const method = matchStaticMemberCall(u.expression, 'Object', OBJECT_CONTAINER_METHODS, scopeStack);
      if (method !== null) {
        return u.arguments.some((arg) => containsForbiddenGlobalExpr(arg));
      }
    }
    return false;
  };

  const extractStaticArrayElements = (expr) => {
    const u = unwrapExpression(expr);
    if (ts.isArrayLiteralExpression(u)) {
      const out = [];
      for (const el of u.elements) {
        if (ts.isSpreadElement(el)) {
          const nested = extractStaticArrayElements(el.expression);
          if (nested) out.push(...nested);
          else out.push(el.expression);
        } else {
          out.push(el);
        }
      }
      return out;
    }
    if (ts.isCallExpression(u)) {
      const method = matchStaticMemberCall(u.expression, 'Object', new Set(['values', 'entries']), scopeStack);
      if (method !== null && u.arguments.length >= 1) {
        const arg0 = unwrapExpression(u.arguments[0]);
        if (ts.isObjectLiteralExpression(arg0)) {
          return getObjectLiteralValueExprs(arg0);
        }
        if (containsForbiddenGlobalExpr(arg0)) {
          return [arg0];
        }
      }
    }
    return undefined;
  };

  const formatGlobalBaseLabel = (expr) => {
    const u = unwrapExpression(expr);
    return ts.isIdentifier(u) ? u.text : 'global';
  };

  const checkGlobalObjectDestructure = (pattern, initExpr) => {
    if (!isForbiddenGlobalObjectBase(initExpr)) return;
    const baseLabel = formatGlobalBaseLabel(initExpr);
    if (ts.isObjectBindingPattern(pattern)) {
      for (const el of pattern.elements) {
        const key = extractStaticPropertyName(el.propertyName ?? el.name, scopeStack);
        if (key && FORBIDDEN_GLOBAL_PROPS.has(key)) {
          report(el, `${baseLabel}.${key} (destructure)`);
        }
      }
    } else if (ts.isObjectLiteralExpression(pattern)) {
      for (const prop of pattern.properties) {
        if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) continue;
        const key = extractStaticPropertyName(prop.name, scopeStack);
        if (key && FORBIDDEN_GLOBAL_PROPS.has(key)) {
          report(prop, `${baseLabel}.${key} (destructure)`);
        }
      }
    }
  };

  const buildObjectLiteralPropMap = (obj) => {
    const propMap = new Map();
    for (const prop of obj.properties) {
      if (ts.isSpreadAssignment(prop)) {
        const spreadExpr = unwrapExpression(prop.expression);
        if (ts.isObjectLiteralExpression(spreadExpr)) {
          for (const [sk, sv] of buildObjectLiteralPropMap(spreadExpr)) {
            propMap.set(sk, sv);
          }
        } else if (ts.isIdentifier(spreadExpr)) {
          const bound = lookupObjectLiteralBinding(spreadExpr.text);
          if (bound) {
            for (const [sk, sv] of buildObjectLiteralPropMap(bound)) {
              propMap.set(sk, sv);
            }
          }
        }
      } else if (ts.isPropertyAssignment(prop)) {
        const k = extractStaticPropertyName(prop.name, scopeStack);
        if (k !== undefined) propMap.set(k, prop.initializer);
      } else if (ts.isShorthandPropertyAssignment(prop)) {
        propMap.set(prop.name.text, prop.name);
      } else if (ts.isGetAccessorDeclaration(prop) || ts.isMethodDeclaration(prop)) {
        const k = extractStaticPropertyName(prop.name, scopeStack);
        const returns = extractReturnExprsFromBody(prop.body);
        if (k !== undefined && returns.length > 0) {
          const tainted = returns.find((r) => containsForbiddenGlobalExpr(r));
          propMap.set(k, tainted ?? returns[0]);
        }
      }
    }
    return propMap;
  };

  const isExprReturningGlobalFn = (expr) => {
    if (!expr) return false;
    const u = unwrapExpression(expr);
    if (ts.isIdentifier(u) && isFnReturningGlobal(u.text)) return true;
    if (ts.isArrowFunction(u) || ts.isFunctionExpression(u)) {
      return extractReturnExprsFromBody(u.body).some((r) => containsForbiddenGlobalExpr(r));
    }
    return false;
  };

  const isPropertyDescriptorTaintingGlobal = (descExpr, visited = new Set()) => {
    if (!descExpr) return false;
    const desc = unwrapExpression(descExpr);
    if (ts.isIdentifier(desc)) {
      if (visited.has(desc.text)) return false;
      visited.add(desc.text);
      const bound = lookupObjectLiteralBinding(desc.text);
      if (bound) return isPropertyDescriptorTaintingGlobal(bound, visited);
      return containsForbiddenGlobalExpr(desc);
    }
    if (!ts.isObjectLiteralExpression(desc)) {
      return containsForbiddenGlobalExpr(desc);
    }
    for (const prop of desc.properties) {
      if (ts.isSpreadAssignment(prop)) {
        if (isPropertyDescriptorTaintingGlobal(prop.expression, visited)) return true;
        continue;
      }
      const k = ts.isShorthandPropertyAssignment(prop)
        ? prop.name.text
        : extractStaticPropertyName(prop.name, scopeStack);
      if (k !== 'value' && k !== 'get') continue;
      if (k === 'get') {
        if (ts.isShorthandPropertyAssignment(prop) && isExprReturningGlobalFn(prop.name)) return true;
        if (ts.isPropertyAssignment(prop) && isExprReturningGlobalFn(prop.initializer)) return true;
      }
      for (const expr of extractGetterReturnExprs(prop)) {
        if (containsForbiddenGlobalExpr(expr) || (k === 'get' && isExprReturningGlobalFn(expr))) {
          return true;
        }
      }
    }
    return false;
  };

  const isPropertyDescriptorMapTaintingGlobal = (propsMapExpr, visited = new Set()) => {
    if (!propsMapExpr) return false;
    const obj = unwrapExpression(propsMapExpr);
    if (ts.isIdentifier(obj)) {
      if (visited.has(obj.text)) return false;
      visited.add(obj.text);
      const bound = lookupObjectLiteralBinding(obj.text);
      if (bound) return isPropertyDescriptorMapTaintingGlobal(bound, visited);
      return containsForbiddenGlobalExpr(obj);
    }
    if (!ts.isObjectLiteralExpression(obj)) {
      return containsForbiddenGlobalExpr(obj);
    }
    for (const prop of obj.properties) {
      if (ts.isSpreadAssignment(prop)) {
        if (isPropertyDescriptorMapTaintingGlobal(prop.expression, visited)) return true;
      } else if (ts.isPropertyAssignment(prop)) {
        if (isPropertyDescriptorTaintingGlobal(prop.initializer, new Set(visited))) return true;
      } else if (ts.isShorthandPropertyAssignment(prop)) {
        if (isPropertyDescriptorTaintingGlobal(prop.name, new Set(visited))) return true;
      }
    }
    return false;
  };

  const trackGlobalAliasesFromBinding = (pattern, initExpr) => {
    if (!pattern) return;
    const p = unwrapExpression(pattern);
    if (ts.isIdentifier(p)) {
      if (initExpr && isForbiddenGlobalObjectBase(initExpr)) recordGlobalAlias(p.text);
      return;
    }
    const init = initExpr ? unwrapExpression(initExpr) : undefined;
    if (ts.isObjectBindingPattern(p)) {
      if (init && isForbiddenGlobalObjectBase(init)) {
        checkGlobalObjectDestructure(p, init);
      }
      const propMap =
        init && ts.isObjectLiteralExpression(init) ? buildObjectLiteralPropMap(init) : undefined;
      for (const el of p.elements) {
        if (el.initializer) {
          trackGlobalAliasesFromBinding(el.name, el.initializer);
        }
        if (propMap) {
          const k = extractStaticPropertyName(el.propertyName ?? el.name, scopeStack);
          if (k !== undefined && propMap.has(k)) {
            trackGlobalAliasesFromBinding(el.name, propMap.get(k));
          }
        }
      }
      return;
    }
    if (ts.isObjectLiteralExpression(p)) {
      if (init && isForbiddenGlobalObjectBase(init)) {
        checkGlobalObjectDestructure(p, init);
      }
      const propMap =
        init && ts.isObjectLiteralExpression(init) ? buildObjectLiteralPropMap(init) : undefined;
      for (const prop of p.properties) {
        if (ts.isPropertyAssignment(prop)) {
          const val = unwrapExpression(prop.initializer);
          if (ts.isBinaryExpression(val) && val.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
            trackGlobalAliasesFromBinding(val.left, val.right);
          }
          if (propMap) {
            const k = extractStaticPropertyName(prop.name, scopeStack);
            if (k !== undefined && propMap.has(k)) {
              trackGlobalAliasesFromBinding(prop.initializer, propMap.get(k));
            }
          }
        } else if (ts.isShorthandPropertyAssignment(prop)) {
          if (prop.objectAssignmentInitializer) {
            trackGlobalAliasesFromBinding(prop.name, prop.objectAssignmentInitializer);
          }
          if (propMap && propMap.has(prop.name.text)) {
            trackGlobalAliasesFromBinding(prop.name, propMap.get(prop.name.text));
          }
        }
      }
      return;
    }
    if (ts.isArrayBindingPattern(p)) {
      for (let i = 0; i < p.elements.length; i++) {
        const el = p.elements[i];
        if (!ts.isBindingElement(el)) continue;
        if (el.initializer) {
          trackGlobalAliasesFromBinding(el.name, el.initializer);
        }
        if (init && ts.isArrayLiteralExpression(init) && i < init.elements.length) {
          trackGlobalAliasesFromBinding(el.name, init.elements[i]);
        }
      }
      return;
    }
    if (ts.isArrayLiteralExpression(p)) {
      for (let i = 0; i < p.elements.length; i++) {
        const el = unwrapExpression(p.elements[i]);
        if (ts.isBinaryExpression(el) && el.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          trackGlobalAliasesFromBinding(el.left, el.right);
        }
        if (init && ts.isArrayLiteralExpression(init) && i < init.elements.length) {
          trackGlobalAliasesFromBinding(p.elements[i], init.elements[i]);
        }
      }
    }
  };

  const visit = (node) => {
    const pushedScope = isScopeNode(node);
    if (pushedScope) {
      const bindings = new Set();
      populateScopeBindings(node, bindings);
      scopeStack.push({
        bindings,
        globalAliases: new Set(),
        stringConsts: new Map(),
        builtinAliases: new Map(),
        fnReturningGlobal: new Set(),
        objectLiteralBindings: new Map(),
        taintedMembers: new Map(),
        taintedContainers: new Set(),
        taintedDynamicExecIds: new Set(),
        taintedRequireIds: new Set(),
        taintedCreateRequireIds: new Set(),
        taintedProcessIds: new Set(),
        taintedReflectGetIds: new Set(),
      });
    }

    // 축 2 (T3-04): 정적 import / export ... from 경계 통합 검사 (프로덕션 코드 대상)
    if (
      !isTestFile &&
      ts.isImportDeclaration(node) &&
      !node.importClause?.isTypeOnly &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      isForbiddenEngineImportSpecifier(node.moduleSpecifier.text)
    ) {
      report(node, `import from ${JSON.stringify(node.moduleSpecifier.text)}`);
    } else if (
      !isTestFile &&
      ts.isExportDeclaration(node) &&
      !node.isTypeOnly &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      isForbiddenEngineImportSpecifier(node.moduleSpecifier.text)
    ) {
      report(node, `export from ${JSON.stringify(node.moduleSpecifier.text)}`);
    }

    // 축 3 (T3-03): 클래스 필드 / getter 오염 멤버 추적
    if (ts.isPropertyDeclaration(node) && node.initializer && node.name) {
      const propName = extractStaticPropertyName(node.name, scopeStack);
      if (propName && containsForbiddenGlobalExpr(node.initializer)) {
        const cls = node.parent;
        if (ts.isClassLike(cls) && cls.name) {
          recordTaintedMember(cls.name.text, propName);
        }
        report(node, `class field ${propName} = global`);
      }
    } else if (ts.isGetAccessorDeclaration(node) && node.body && node.name) {
      const propName = extractStaticPropertyName(node.name, scopeStack);
      if (propName && extractReturnExprsFromBody(node.body).some((r) => containsForbiddenGlobalExpr(r))) {
        report(node, `class getter ${propName}() returns global`);
      }
    }

    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      if (extractReturnExprsFromBody(node.body).some((r) => containsForbiddenGlobalExpr(r))) {
        recordFnReturningGlobal(node.name.text, true);
      }
    }

    if (ts.isVariableDeclaration(node) && node.initializer) {
      const isConst =
        node.parent &&
        ts.isVariableDeclarationList(node.parent) &&
        (node.parent.flags & ts.NodeFlags.Const) !== 0;
      if (ts.isIdentifier(node.name)) {
        const init = unwrapExpression(node.initializer);
        if (isConst) {
          const strVal = extractStaticString(node.initializer, scopeStack);
          if (strVal !== undefined) recordStringConst(node.name.text, strVal);
        }
        const builtinTarget = resolveBuiltinName(node.initializer, scopeStack);
        if (builtinTarget !== null) recordBuiltinAlias(node.name.text, builtinTarget);
        if (isTaintedDynamicExecExpr(node.initializer)) {
          recordTaintedDynamicExec(node.name.text);
        }
        if (isProcessExpr(node.initializer)) {
          recordScopedSet('taintedProcessIds', node.name.text);
        }
        if (isReflectGetExpr(node.initializer)) {
          recordScopedSet('taintedReflectGetIds', node.name.text);
        }
        if (ts.isIdentifier(init) && init.text === 'require') {
          recordScopedSet('taintedRequireIds', node.name.text);
        }
        if (ts.isIdentifier(init) && init.text === 'createRequire') {
          recordScopedSet('taintedCreateRequireIds', node.name.text);
        }
        if (ts.isObjectLiteralExpression(init)) {
          recordObjectLiteralBinding(node.name.text, init);
          // 축 3 (T3-03): 객체 리터럴 멤버 taint (const box = { g: globalThis };)
          for (const prop of init.properties) {
            const k = ts.isShorthandPropertyAssignment(prop)
              ? prop.name.text
              : extractStaticPropertyName(prop.name, scopeStack);
            if (!k) continue;
            if (extractGetterReturnExprs(prop).some((e) => containsForbiddenGlobalExpr(e))) {
              recordTaintedMember(node.name.text, k);
            }
          }
        }
        if (ts.isArrayLiteralExpression(init)) {
          if (init.elements.some((el) => containsForbiddenGlobalExpr(ts.isSpreadElement(el) ? el.expression : el))) {
            recordTaintedContainer(node.name.text);
          }
        }
        if (
          (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) &&
          extractReturnExprsFromBody(init.body).some((r) => containsForbiddenGlobalExpr(r))
        ) {
          recordFnReturningGlobal(node.name.text);
        }
      }
      trackGlobalAliasesFromBinding(node.name, node.initializer);
    } else if (ts.isParameter(node) && node.initializer) {
      trackGlobalAliasesFromBinding(node.name, node.initializer);
    }

    if (ts.isPropertyAccessExpression(node)) {
      const base = unwrapExpression(node.expression);
      const prop = node.name.text;
      if (isProcessExpr(base) && (prop === 'mainModule' || prop === 'getBuiltinModule')) {
        report(node, `process.${prop}`);
      } else if (ts.isMetaProperty(base) && prop === 'resolve') {
        if (ts.isCallExpression(node.parent) && node.parent.expression === node) {
          const spec = extractStaticString(node.parent.arguments[0], scopeStack);
          if (spec === undefined || isForbiddenEngineImportSpecifier(spec)) {
            report(node, 'import.meta.resolve(...)');
          }
        } else {
          report(node, 'import.meta.resolve');
        }
      } else if (
        ts.isIdentifier(base) &&
        FORBIDDEN_MEMBER_ACCESS_BASES.has(base.text) &&
        (base.text === 'window' || base.text === 'document' || !isLocallyBound(base.text))
      ) {
        report(node, `${base.text}.${prop}`);
      } else if (isForbiddenGlobalObjectBase(base) && FORBIDDEN_GLOBAL_PROPS.has(prop)) {
        report(node, `${formatGlobalBaseLabel(base)}.${prop}`);
      } else if (isForbiddenGlobalObjectBase(base) && prop === 'Function') {
        report(node, `${formatGlobalBaseLabel(base)}.Function`);
      } else if ((prop === 'window' || prop === 'document') && !ts.isIdentifier(base)) {
        report(node, `expr.${prop}`);
      } else if (prop === 'items' && !node.questionDotToken) {
        report(node, '.items');
      }
    } else if (ts.isElementAccessExpression(node)) {
      const base = unwrapExpression(node.expression);
      const key = extractStaticString(node.argumentExpression, scopeStack);
      if (isProcessExpr(base) && (key === 'mainModule' || key === 'getBuiltinModule')) {
        report(node, `process[${JSON.stringify(key)}]`);
      } else if (ts.isMetaProperty(base) && key === 'resolve') {
        report(node, 'import.meta["resolve"]');
      } else if (isForbiddenGlobalObjectBase(base) && key !== undefined && FORBIDDEN_GLOBAL_PROPS.has(key)) {
        report(node, `${formatGlobalBaseLabel(base)}[${JSON.stringify(key)}]`);
      }
    } else if (ts.isObjectBindingPattern(node)) {
      const parent = node.parent;
      if (
        parent &&
        (ts.isVariableDeclaration(parent) ||
          ts.isParameter(parent) ||
          ts.isBindingElement(parent)) &&
        parent.name === node &&
        parent.initializer
      ) {
        checkGlobalObjectDestructure(node, parent.initializer);
        if (resolveBuiltinName(parent.initializer, scopeStack) === 'Reflect') {
          for (const el of node.elements) {
            const propKey = extractStaticPropertyName(el.propertyName ?? el.name, scopeStack);
            if (propKey && REFLECT_ACCESS_METHODS.has(propKey) && ts.isIdentifier(el.name)) {
              recordScopedSet('taintedReflectGetIds', el.name.text);
            }
          }
        }
        const initObj = unwrapExpression(parent.initializer);
        if (ts.isObjectLiteralExpression(initObj)) {
          const pm = buildObjectLiteralPropMap(initObj);
          for (const el of node.elements) {
            const propKey = extractStaticPropertyName(el.propertyName ?? el.name, scopeStack);
            const propVal = propKey !== undefined ? pm.get(propKey) : undefined;
            if (propVal && ts.isIdentifier(el.name) && isTaintedDynamicExecExpr(propVal)) {
              recordTaintedDynamicExec(el.name.text);
            }
          }
        }
        // 축 3 (T3-02): 자기참조 전역 구조분해 ({ globalThis: g } = globalThis;)
        if (isForbiddenGlobalObjectBase(parent.initializer)) {
          for (const el of node.elements) {
            const propKey = extractStaticPropertyName(el.propertyName ?? el.name, scopeStack);
            if (propKey && FORBIDDEN_GLOBAL_SELF_PROPS.has(propKey) && ts.isIdentifier(el.name)) {
              recordGlobalAlias(el.name.text);
            }
          }
        }
      }
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      trackGlobalAliasesFromBinding(unwrapExpression(node.left), node.right);
      const lhs = unwrapExpression(node.left);
      if (ts.isIdentifier(lhs)) {
        const builtinTarget = resolveBuiltinName(node.right, scopeStack);
        if (builtinTarget !== null) recordBuiltinAlias(lhs.text, builtinTarget);
        if (isTaintedDynamicExecExpr(node.right)) recordTaintedDynamicExec(lhs.text);
        if (isProcessExpr(node.right)) recordScopedSet('taintedProcessIds', lhs.text);
        if (isReflectGetExpr(node.right)) recordScopedSet('taintedReflectGetIds', lhs.text);
      }
    } else if (ts.isForInStatement(node)) {
      const iter = unwrapExpression(node.expression);
      if (containsForbiddenGlobalExpr(iter)) {
        report(node, 'for-in over global object or container');
      }
    } else if (ts.isForOfStatement(node)) {
      const iterExpr = unwrapExpression(node.expression);
      if (ts.isIdentifier(iterExpr) && isTaintedContainer(iterExpr.text)) {
        if (ts.isVariableDeclarationList(node.initializer)) {
          for (const decl of node.initializer.declarations) {
            if (ts.isIdentifier(decl.name)) recordGlobalAlias(decl.name.text);
          }
        } else if (ts.isIdentifier(unwrapExpression(node.initializer))) {
          recordGlobalAlias(unwrapExpression(node.initializer).text);
        }
      }
      const elems = extractStaticArrayElements(node.expression);
      if (elems) {
        for (const el of elems) {
          if (ts.isVariableDeclarationList(node.initializer)) {
            for (const decl of node.initializer.declarations) {
              trackGlobalAliasesFromBinding(decl.name, el);
            }
          } else {
            trackGlobalAliasesFromBinding(unwrapExpression(node.initializer), el);
          }
        }
      }
    } else if (ts.isNewExpression(node)) {
      if (isProxyReturningGlobal(node)) {
        report(node, 'new Proxy(global/trap, ...)');
      }
      if (isTaintedDynamicExecExpr(unwrapExpression(node.expression))) {
        report(node, 'new Function(...)');
      }
    } else if (ts.isCallExpression(node)) {
      const callee = unwrapExpression(node.expression);
      if (callee.kind === ts.SyntaxKind.ImportKeyword) {
        const arg0 = node.arguments[0];
        const spec = extractStaticString(arg0, scopeStack);
        if (spec === undefined || isForbiddenEngineImportSpecifier(spec)) {
          report(node, 'import(...)');
        }
      } else if (
        ts.isIdentifier(callee) &&
        (callee.text === 'createRequire' ||
          hasScopedSet('taintedCreateRequireIds', callee.text) ||
          callee.text === 'require' ||
          hasScopedSet('taintedRequireIds', callee.text))
      ) {
        if (callee.text === 'createRequire' || hasScopedSet('taintedCreateRequireIds', callee.text)) {
          report(node, 'createRequire(...)');
        } else {
          const spec = extractStaticString(node.arguments[0], scopeStack);
          if (spec === undefined || isForbiddenEngineImportSpecifier(spec)) {
            report(node, 'require(...)');
          }
        }
      } else if (
        ts.isIdentifier(callee) &&
        hasScopedSet('taintedReflectGetIds', callee.text) &&
        node.arguments.length >= 2 &&
        isForbiddenGlobalObjectBase(node.arguments[0])
      ) {
        const key = extractStaticString(node.arguments[1], scopeStack);
        if (key !== undefined && FORBIDDEN_GLOBAL_PROPS.has(key)) {
          report(node, `Reflect.get(global, ${JSON.stringify(key)})`);
        }
      } else if (
        ((ts.isPropertyAccessExpression(callee) && callee.name.text === 'require') ||
          (ts.isElementAccessExpression(callee) &&
            extractStaticString(callee.argumentExpression, scopeStack) === 'require')) &&
        isForbiddenGlobalObjectBase(callee.expression)
      ) {
        const spec = extractStaticString(node.arguments[0], scopeStack);
        if (spec === undefined || isForbiddenEngineImportSpecifier(spec)) {
          report(node, `${formatGlobalBaseLabel(callee.expression)}.require(...)`);
        }
      } else if (
        ts.isPropertyAccessExpression(callee) &&
        isProcessExpr(callee.expression) &&
        (callee.name.text === 'getBuiltinModule' || callee.name.text === 'mainModule')
      ) {
        report(node, `process.${callee.name.text}(...)`);
      } else if (
        (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) &&
        ts.isMetaProperty(unwrapExpression(callee.expression)) &&
        ((ts.isPropertyAccessExpression(callee) && callee.name.text === 'resolve') ||
          (ts.isElementAccessExpression(callee) &&
            extractStaticString(callee.argumentExpression, scopeStack) === 'resolve'))
      ) {
        const spec = extractStaticString(node.arguments[0], scopeStack);
        if (spec === undefined || isForbiddenEngineImportSpecifier(spec)) {
          report(node, 'import.meta.resolve(...)');
        }
      } else if (isTaintedDynamicExecExpr(callee)) {
        report(node, 'dynamic code execution (eval/Function)');
      } else {
        if (
          ts.isPropertyAccessExpression(callee) &&
          (callee.name.text === 'push' || callee.name.text === 'unshift' || callee.name.text === 'splice')
        ) {
          const arrBase = unwrapExpression(callee.expression);
          if (ts.isIdentifier(arrBase) && node.arguments.some((arg) => containsForbiddenGlobalExpr(arg))) {
            recordTaintedContainer(arrBase.text);
          }
        }
        if (ts.isPropertyAccessExpression(callee) && ARRAY_HOF_METHODS.has(callee.name.text)) {
          const arrBase = unwrapExpression(callee.expression);
          const isTaintedArr =
            (ts.isIdentifier(arrBase) && isTaintedContainer(arrBase.text)) ||
            containsForbiddenGlobalExpr(arrBase);
          const cb = node.arguments[0] ? unwrapExpression(node.arguments[0]) : undefined;
          if (
            isTaintedArr &&
            cb &&
            (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb)) &&
            cb.parameters.length > 0 &&
            ts.isIdentifier(cb.parameters[0].name)
          ) {
            // 콜백 파라미터를 임시 스코프에 전역 별칭으로 예약
            const cbParam = cb.parameters[0].name.text;
            const cbBindings = new Set([cbParam]);
            const cbAliases = new Set([cbParam]);
            scopeStack.push({
              bindings: cbBindings,
              globalAliases: cbAliases,
              stringConsts: new Map(),
              builtinAliases: new Map(),
              fnReturningGlobal: new Set(),
              objectLiteralBindings: new Map(),
              taintedMembers: new Map(),
              taintedContainers: new Set(),
              taintedDynamicExecIds: new Set(),
              taintedRequireIds: new Set(),
              taintedCreateRequireIds: new Set(),
              taintedProcessIds: new Set(),
              taintedReflectGetIds: new Set(),
            });
            visit(cb.body);
            scopeStack.pop();
            if (pushedScope) scopeStack.pop();
            return;
          }
        }
        const reflectApply = matchStaticMemberCall(callee, 'Reflect', new Set(['apply', 'construct']), scopeStack);
        if (reflectApply !== null && node.arguments.length >= 1) {
          const targetFn = unwrapExpression(node.arguments[0]);
          if (isTaintedDynamicExecExpr(targetFn)) {
            report(node, `Reflect.${reflectApply}(eval/Function, ...)`);
          } else if (isReflectGetExpr(targetFn)) {
            report(node, `Reflect.${reflectApply}(Reflect.get, ...)`);
          }
        }
        const objSetProto = matchStaticMemberCall(callee, 'Object', new Set(['setPrototypeOf']), scopeStack);
        const refSetProto = matchStaticMemberCall(callee, 'Reflect', new Set(['setPrototypeOf']), scopeStack);
        if ((objSetProto !== null || refSetProto !== null) && node.arguments.length >= 2) {
          const target = unwrapExpression(node.arguments[0]);
          if (ts.isIdentifier(target) && isForbiddenGlobalObjectBase(node.arguments[1])) {
            recordGlobalAlias(target.text);
          }
        }
        const reflectMethod = matchStaticMemberCall(callee, 'Reflect', REFLECT_ACCESS_METHODS, scopeStack);
        if (reflectMethod !== null && node.arguments.length >= 2 && isForbiddenGlobalObjectBase(node.arguments[0])) {
          const key = extractStaticString(node.arguments[1], scopeStack);
          if (key !== undefined && FORBIDDEN_GLOBAL_PROPS.has(key)) {
            report(node, `Reflect.${reflectMethod}(global, ${JSON.stringify(key)})`);
          }
        }
        const objDescMethod = matchStaticMemberCall(callee, 'Object', OBJECT_DESCRIPTOR_METHODS, scopeStack);
        if (objDescMethod !== null && node.arguments.length >= 1 && isForbiddenGlobalObjectBase(node.arguments[0])) {
          if (objDescMethod === 'getOwnPropertyDescriptors') {
            report(node, 'Object.getOwnPropertyDescriptors(global)');
          } else if (node.arguments.length >= 2) {
            const key = extractStaticString(node.arguments[1], scopeStack);
            if (key !== undefined && FORBIDDEN_GLOBAL_PROPS.has(key)) {
              report(node, `Object.getOwnPropertyDescriptor(global, ${JSON.stringify(key)})`);
            }
          }
        }
        const objExtractMethod = matchStaticMemberCall(callee, 'Object', OBJECT_EXTRACT_METHODS, scopeStack);
        if (objExtractMethod !== null && node.arguments.length >= 1 && containsForbiddenGlobalExpr(node.arguments[0])) {
          report(node, `Object.${objExtractMethod}({ ...global })`);
        }
        const objAssignMethod = matchStaticMemberCall(callee, 'Object', new Set(['assign']), scopeStack);
        if (objAssignMethod !== null && node.arguments.some((arg) => containsForbiddenGlobalExpr(arg))) {
          report(node, 'Object.assign(..., global)');
        }
        const objDefinePropMethod = matchStaticMemberCall(callee, 'Object', DEFINE_PROPERTY_METHODS, scopeStack);
        const reflectDefinePropMethod = matchStaticMemberCall(callee, 'Reflect', DEFINE_PROPERTY_METHODS, scopeStack);
        if ((objDefinePropMethod !== null || reflectDefinePropMethod !== null) && node.arguments.length >= 3) {
          const target = unwrapExpression(node.arguments[0]);
          if (ts.isIdentifier(target) && isPropertyDescriptorTaintingGlobal(node.arguments[2])) {
            recordGlobalAlias(target.text);
          }
        }
        const objDefinePropsMethod = matchStaticMemberCall(callee, 'Object', DEFINE_PROPERTIES_METHODS, scopeStack);
        if (objDefinePropsMethod !== null && node.arguments.length >= 2) {
          const target = unwrapExpression(node.arguments[0]);
          if (ts.isIdentifier(target) && isPropertyDescriptorMapTaintingGlobal(node.arguments[1])) {
            recordGlobalAlias(target.text);
          }
        }
      }
    } else if (ts.isIdentifier(node)) {
      if (FORBIDDEN_IDENTIFIERS.has(node.text)) {
        report(node, node.text);
      } else if (
        FORBIDDEN_REFERENCE_GLOBALS.has(node.text) &&
        !isNonReferenceGlobalIdentifier(node) &&
        (node.text === 'window' || node.text === 'document' || !isLocallyBound(node.text))
      ) {
        report(node, node.text);
      }
    }
    ts.forEachChild(node, visit);
    if (pushedScope) scopeStack.pop();
  };

  visit(sf);
}

if (violations > 0) {
  console.error(`\nFAIL: src/engine/ 에서 DOM 참조 ${violations}건 발견 — 엔진 우선 원칙 §3.0 위반.`);
  process.exit(1);
}
console.log('✓ 엔진 계층 DOM 참조 없음 (AST 정적 감시 통과)');
