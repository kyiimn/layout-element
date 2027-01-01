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
const FORBIDDEN_ENGINE_IMPORT_RE = /(?:^|\/)(?:css-color|dom-paint-applier|note-band-dom|note-band-routing|components|resource)(?:\/|$|\.)|(?:^|\/)utils(?:\/index(?:\.[cm]?[jt]s)?)?$/;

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

function evalStaticNumberFromScope(expr, scopeStack, depth = 0) {
  if (!expr || depth > 8) return undefined;
  const u = unwrapExpression(expr);
  if (ts.isNumericLiteral(u)) return Number(u.text);
  if (ts.isPrefixUnaryExpression(u)) {
    const operand = evalStaticNumberFromScope(u.operand, scopeStack, depth + 1);
    if (operand === undefined) return undefined;
    if (u.operator === ts.SyntaxKind.MinusToken) return -operand;
    if (u.operator === ts.SyntaxKind.PlusToken) return operand;
    return undefined;
  }
  if (ts.isIdentifier(u) && Array.isArray(scopeStack)) {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      const scope = scopeStack[i];
      if (scope.numericConsts && scope.numericConsts.has(u.text)) {
        return scope.numericConsts.get(u.text);
      }
      if (scope.bindings && scope.bindings.has(u.text)) return undefined;
    }
  }
  return undefined;
}

function extractStringCodeMethodName(expr) {
  const u = unwrapExpression(expr);
  if (
    ts.isPropertyAccessExpression(u) &&
    (u.name.text === 'fromCharCode' || u.name.text === 'fromCodePoint') &&
    ts.isIdentifier(unwrapExpression(u.expression)) &&
    unwrapExpression(u.expression).text === 'String'
  ) {
    return u.name.text;
  }
  return undefined;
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
  if (ts.isCallExpression(unwrapped) && Array.isArray(scopeStack)) {
    const callee = unwrapExpression(unwrapped.expression);
    {
      let methodName = extractStringCodeMethodName(callee);
      let codeArgs;
      if (methodName) {
        codeArgs = unwrapped.arguments;
      } else if (
        ts.isPropertyAccessExpression(callee) &&
        (callee.name.text === 'apply' || callee.name.text === 'call')
      ) {
        methodName = extractStringCodeMethodName(callee.expression);
        if (methodName) {
          if (callee.name.text === 'apply') {
            const argsArray = unwrapped.arguments.length >= 2
              ? unwrapExpression(unwrapped.arguments[1])
              : undefined;
            if (argsArray && ts.isArrayLiteralExpression(argsArray)) {
              codeArgs = argsArray.elements;
            }
          } else {
            codeArgs = unwrapped.arguments.slice(1);
          }
        }
      }
      if (methodName && codeArgs && codeArgs.length > 0) {
        const codes = [];
        let allNumeric = true;
        for (const arg of codeArgs) {
          if (ts.isSpreadElement(arg)) {
            allNumeric = false;
            break;
          }
          const num = evalStaticNumberFromScope(arg, scopeStack);
          if (num === undefined) {
            allNumeric = false;
            break;
          }
          codes.push(num);
        }
        if (allNumeric) {
          try {
            return methodName === 'fromCharCode'
              ? String.fromCharCode(...codes)
              : String.fromCodePoint(...codes);
          } catch {
            return undefined;
          }
        }
      }
    }
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'join') {
      const arrayExpr = unwrapExpression(callee.expression);
      let parts;
      let allStatic = false;
      if (ts.isArrayLiteralExpression(arrayExpr)) {
        parts = [];
        allStatic = true;
        for (const el of arrayExpr.elements) {
          if (ts.isSpreadElement(el)) {
            allStatic = false;
            break;
          }
          const part = extractStaticString(el, scopeStack);
          if (part === undefined) {
            allStatic = false;
            break;
          }
          parts.push(part);
        }
      } else if (ts.isIdentifier(arrayExpr)) {
        for (let i = scopeStack.length - 1; i >= 0; i--) {
          const scope = scopeStack[i];
          if (scope.stringArrayConsts && scope.stringArrayConsts.has(arrayExpr.text)) {
            parts = scope.stringArrayConsts.get(arrayExpr.text);
            allStatic = true;
            break;
          }
          if (scope.bindings && scope.bindings.has(arrayExpr.text)) break;
        }
      }
      if (allStatic && parts) {
        let separator = ',';
        if (unwrapped.arguments.length >= 1) {
          const sepValue = extractStaticString(unwrapped.arguments[0], scopeStack);
          if (sepValue === undefined) return undefined;
          separator = sepValue;
        }
        return parts.join(separator);
      }
    }
    if (ts.isIdentifier(callee)) {
      for (let i = scopeStack.length - 1; i >= 0; i--) {
        const scope = scopeStack[i];
        if (scope.stringFactories && scope.stringFactories.has(callee.text)) {
          return scope.stringFactories.get(callee.text);
        }
        if (scope.bindings && scope.bindings.has(callee.text)) break;
      }
    }
  }
  return undefined;
}

function extractStaticStringCandidates(expr, scopeStack) {
  if (!expr) return [];
  const u = unwrapExpression(expr);
  if (ts.isConditionalExpression(u)) {
    return [
      ...extractStaticStringCandidates(u.whenTrue, scopeStack),
      ...extractStaticStringCandidates(u.whenFalse, scopeStack),
    ];
  }
  const value = extractStaticString(expr, scopeStack);
  return value !== undefined ? [value] : [];
}

function extractStaticStringArray(expr, scopeStack) {
  if (!expr) return undefined;
  const u = unwrapExpression(expr);
  if (!ts.isArrayLiteralExpression(u)) return undefined;
  const out = [];
  for (const el of u.elements) {
    if (ts.isSpreadElement(el)) return undefined;
    const part = extractStaticString(el, scopeStack);
    if (part === undefined) return undefined;
    out.push(part);
  }
  return out;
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

function collectBindingIdentifiers(nameNode, out = []) {
  if (!nameNode) return out;
  if (ts.isIdentifier(nameNode)) {
    out.push(nameNode.text);
  } else if (ts.isObjectBindingPattern(nameNode) || ts.isArrayBindingPattern(nameNode)) {
    for (const el of nameNode.elements) {
      if (ts.isBindingElement(el)) collectBindingIdentifiers(el.name, out);
    }
  }
  return out;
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

function hasOwnThisBinding(node) {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isConstructorDeclaration(node)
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
    const text = src.slice(node.getStart(sf), node.getEnd()).replace(/\s+/g, ' ').trim();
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
    if (scopeStack.length > 0) scopeStack[scopeStack.length - 1].stringConsts.set(name, value);
  };

  const deleteStringConst = (name) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      const scope = scopeStack[i];
      if (scope.stringConsts.has(name)) {
        scope.stringConsts.delete(name);
        return;
      }
      if (scope.bindings.has(name)) return;
    }
  };

  const lookupStringConst = (name) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      const scope = scopeStack[i];
      if (scope.stringConsts.has(name)) return scope.stringConsts.get(name);
      if (scope.bindings.has(name)) return undefined;
    }
    return undefined;
  };

  const recordStringArrayConst = (name, value) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      if (scopeStack[i].bindings.has(name)) {
        scopeStack[i].stringArrayConsts.set(name, value);
        return;
      }
    }
    if (scopeStack.length > 0) scopeStack[scopeStack.length - 1].stringArrayConsts.set(name, value);
  };

  const deleteStringArrayConst = (name) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      const scope = scopeStack[i];
      if (scope.stringArrayConsts.has(name)) {
        scope.stringArrayConsts.delete(name);
        return;
      }
      if (scope.bindings.has(name)) return;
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

  const recordFnReturningImportMeta = (name, skipTopScope = false) => {
    const startIdx = skipTopScope ? scopeStack.length - 2 : scopeStack.length - 1;
    for (let i = startIdx; i >= 0; i--) {
      if (scopeStack[i].bindings.has(name)) {
        scopeStack[i].fnReturningImportMeta.add(name);
        return;
      }
    }
    if (startIdx >= 0) scopeStack[startIdx].fnReturningImportMeta.add(name);
  };

  const isTaintedThisContext = () =>
    scopeStack.some((scope) => scope.taintedThis === true || scope.ownThisBinding === true);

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
    'map', 'forEach', 'filter', 'flatMap', 'some', 'every', 'find', 'reduce', 'reduceRight',
  ]);
  const DYNAMIC_EXEC_WRAPPERS = new Set(['call', 'apply', 'bind']);
  const ARRAY_DYNAMIC_EXEC_RETURN_METHODS = new Set([
    'at', 'pop', 'shift', 'slice', 'find', 'findLast', 'filter', 'splice',
    'concat', 'flat', 'flatMap', 'reverse', 'sort', 'with', 'toSorted', 'toReversed', 'toSpliced',
  ]);
  const CONTAINER_ELEMENT_RETURN_METHODS = new Set([
    'at', 'pop', 'shift', 'slice', 'find', 'findLast', 'filter', 'splice',
    'concat', 'flat', 'flatMap', 'reverse', 'sort', 'with', 'toSorted', 'toReversed', 'toSpliced',
  ]);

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

  const evalStaticNumber = (expr, depth = 0) =>
    evalStaticNumberFromScope(expr, scopeStack, depth);

  const recordNumericConst = (name, value) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      if (scopeStack[i].bindings.has(name)) {
        scopeStack[i].numericConsts.set(name, value);
        return;
      }
    }
    if (scopeStack.length > 0) scopeStack[scopeStack.length - 1].numericConsts.set(name, value);
  };

  const recordStringFactory = (name, value, skipTopScope = false) => {
    const startIdx = skipTopScope ? scopeStack.length - 2 : scopeStack.length - 1;
    for (let i = startIdx; i >= 0; i--) {
      if (scopeStack[i].bindings.has(name)) {
        scopeStack[i].stringFactories.set(name, value);
        return;
      }
    }
    if (startIdx >= 0) scopeStack[startIdx].stringFactories.set(name, value);
  };

  const getStringFactoryValue = (fnNode) => {
    if (!fnNode || !fnNode.body) return undefined;
    const returns = extractReturnExprsFromBody(fnNode.body);
    if (returns.length === 0) return undefined;
    const values = returns.map((r) => extractStaticString(r, scopeStack));
    if (values.some((v) => v === undefined)) return undefined;
    if (!values.every((v) => v === values[0])) return undefined;
    return values[0];
  };

  const recordFunctionBinding = (name, fnNode, skipTopScope = false) => {
    const startIdx = skipTopScope ? scopeStack.length - 2 : scopeStack.length - 1;
    for (let i = startIdx; i >= 0; i--) {
      if (scopeStack[i].bindings.has(name)) {
        scopeStack[i].functionBindings.set(name, fnNode);
        return;
      }
    }
    if (startIdx >= 0) scopeStack[startIdx].functionBindings.set(name, fnNode);
  };

  const lookupFunctionBinding = (name) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      const scope = scopeStack[i];
      if (scope.functionBindings.has(name)) return scope.functionBindings.get(name);
      if (scope.bindings.has(name)) return undefined;
    }
    return undefined;
  };

  const isDynamicExecFactory = (name) => hasScopedSet('dynamicExecFactoryIds', name);

  const isImportMetaExpr = (expr) => {
    if (!expr) return false;
    const u = unwrapExpression(expr);
    if (ts.isMetaProperty(u)) return true;
    if (ts.isIdentifier(u) && hasScopedSet('taintedImportMetaIds', u.text)) return true;
    if (ts.isCallExpression(u)) {
      const callee = unwrapExpression(u.expression);
      if (ts.isIdentifier(callee) && hasScopedSet('fnReturningImportMeta', callee.text)) return true;
      if (ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)) {
        if (extractReturnExprsFromBody(callee.body).some((r) => isImportMetaExpr(r))) return true;
      }
    }
    return false;
  };

  const isRequireAliasExpr = (expr) => {
    if (!expr) return false;
    const u = unwrapExpression(expr);
    if (ts.isIdentifier(u)) return u.text === 'require' || hasScopedSet('taintedRequireIds', u.text);
    if (ts.isPropertyAccessExpression(u)) {
      return u.name.text === 'require' && isForbiddenGlobalObjectBase(u.expression);
    }
    if (ts.isElementAccessExpression(u)) {
      return extractStaticString(u.argumentExpression, scopeStack) === 'require'
        && isForbiddenGlobalObjectBase(u.expression);
    }
    return false;
  };

  const isDynamicExecArrayLike = (expr, depth = 0) => {
    if (!expr || depth > 8) return false;
    const u = unwrapExpression(expr);
    if (ts.isArrayLiteralExpression(u)) {
      return u.elements.some((el) =>
        isTaintedDynamicExecExpr(ts.isSpreadElement(el) ? el.expression : el, depth + 1),
      );
    }
    if (ts.isIdentifier(u)) return hasScopedSet('taintedDynamicExecContainers', u.text);
    if (ts.isCallExpression(u)) {
      const callee = unwrapExpression(u.expression);
      if (ts.isPropertyAccessExpression(callee)) {
        return ARRAY_DYNAMIC_EXEC_RETURN_METHODS.has(callee.name.text)
          && isDynamicExecArrayLike(callee.expression, depth + 1);
      }
      if (ts.isElementAccessExpression(callee)) {
        const method = extractStaticString(callee.argumentExpression, scopeStack);
        return method !== undefined
          && ARRAY_DYNAMIC_EXEC_RETURN_METHODS.has(method)
          && isDynamicExecArrayLike(callee.expression, depth + 1);
      }
    }
    return false;
  };

  const isConstructorAccess = (expr) => {
    if (!expr) return false;
    const u = unwrapExpression(expr);
    if (ts.isPropertyAccessExpression(u)) return u.name.text === 'constructor';
    if (ts.isElementAccessExpression(u)) {
      return extractStaticString(u.argumentExpression, scopeStack) === 'constructor';
    }
    return false;
  };

  const isFunctionLikeConstructorReceiver = (expr, depth = 0) => {
    if (!expr || depth > 8) return false;
    const u = unwrapExpression(expr);
    if (ts.isArrowFunction(u) || ts.isFunctionExpression(u)) return true;
    if (ts.isIdentifier(u)) {
      if (isTaintedDynamicExec(u.text)) return true;
      if (lookupFunctionBinding(u.text)) return true;
      if (resolveBuiltinName(u, scopeStack) !== null) return true;
      return isForbiddenGlobalObjectBase(u);
    }
    if (ts.isPropertyAccessExpression(u)) {
      if (u.name.text === 'constructor') return true;
      if (u.name.text === 'prototype' && isTaintedDynamicExecExpr(u.expression, depth + 1)) return true;
      return isTaintedDynamicExecExpr(u, depth + 1);
    }
    if (ts.isElementAccessExpression(u)) {
      const key = extractStaticString(u.argumentExpression, scopeStack);
      if (key === 'constructor') return true;
      if (key === 'prototype' && isTaintedDynamicExecExpr(u.expression, depth + 1)) return true;
      return isTaintedDynamicExecExpr(u, depth + 1);
    }
    if (ts.isCallExpression(u)) {
      const callee = unwrapExpression(u.expression);
      if (ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)) return true;
      if (ts.isIdentifier(callee)) {
        const fnNode = lookupFunctionBinding(callee.text);
        if (
          fnNode &&
          extractReturnExprsFromBody(fnNode.body).some((r) => {
            const ru = unwrapExpression(r);
            return ts.isArrowFunction(ru) || ts.isFunctionExpression(ru);
          })
        ) {
          return true;
        }
      }
      return isTaintedDynamicExecExpr(u, depth + 1);
    }
    if (isForbiddenGlobalObjectBase(u)) return true;
    return isTaintedDynamicExecExpr(u, depth + 1);
  };

  const isIdentityFnReturningTaintedArg = (fnNode, args, predicate) => {
    if (!fnNode || !args || !fnNode.parameters || fnNode.parameters.length === 0) return false;
    const returns = extractReturnExprsFromBody(fnNode.body);
    if (returns.length === 0) return false;
    for (let i = 0; i < fnNode.parameters.length; i++) {
      const param = fnNode.parameters[i];
      if (!ts.isIdentifier(param.name)) continue;
      const arg = args[i];
      if (!arg) continue;
      const argExpr = ts.isSpreadElement(arg) ? arg.expression : arg;
      const returnsParam = returns.some((r) => {
        const ru = unwrapExpression(r);
        return ts.isIdentifier(ru) && ru.text === param.name.text;
      });
      if (!returnsParam) continue;
      if (predicate(argExpr)) return true;
    }
    return false;
  };

  const recordBindingNamesAsDynamicExec = (nameNode) => {
    if (!nameNode) return;
    if (ts.isIdentifier(nameNode)) {
      recordTaintedDynamicExec(nameNode.text);
      return;
    }
    if (ts.isObjectBindingPattern(nameNode) || ts.isArrayBindingPattern(nameNode)) {
      for (const el of nameNode.elements) {
        if (ts.isBindingElement(el)) recordBindingNamesAsDynamicExec(el.name);
      }
    }
  };

  const trackDynamicExecFromBinding = (pattern, initExpr) => {
    if (!pattern || !initExpr) return;
    const p = unwrapExpression(pattern);
    const init = unwrapExpression(initExpr);
    if (ts.isIdentifier(p)) {
      if (isTaintedDynamicExecExpr(init)) recordTaintedDynamicExec(p.text);
      return;
    }
    if (ts.isArrayBindingPattern(p)) {
      const initArr = ts.isArrayLiteralExpression(init) ? init : undefined;
      for (let i = 0; i < p.elements.length; i++) {
        const el = p.elements[i];
        if (!ts.isBindingElement(el)) continue;
        let tainted = false;
        if (initArr && i < initArr.elements.length) {
          const src = initArr.elements[i];
          tainted = isTaintedDynamicExecExpr(ts.isSpreadElement(src) ? src.expression : src);
        }
        if (el.initializer && isTaintedDynamicExecExpr(el.initializer)) tainted = true;
        if (tainted) recordBindingNamesAsDynamicExec(el.name);
      }
      return;
    }
    if (ts.isObjectBindingPattern(p)) {
      const pm = init ? buildObjectLiteralPropMap(init) : undefined;
      const isCtorReceiver = isFunctionLikeConstructorReceiver(init);
      for (const el of p.elements) {
        if (!ts.isBindingElement(el)) continue;
        const key = extractStaticPropertyName(el.propertyName ?? el.name, scopeStack);
        const val = key !== undefined && pm ? pm.get(key) : undefined;
        const fromCtorReceiver = isCtorReceiver && key === 'constructor';
        if (
          fromCtorReceiver ||
          (val && isTaintedDynamicExecExpr(val)) ||
          (el.initializer && isTaintedDynamicExecExpr(el.initializer))
        ) {
          recordBindingNamesAsDynamicExec(el.name);
        }
      }
      return;
    }
    if (ts.isArrayLiteralExpression(p)) {
      const initArr = ts.isArrayLiteralExpression(init) ? init : undefined;
      for (let i = 0; i < p.elements.length; i++) {
        const target = unwrapExpression(p.elements[i]);
        if (!ts.isIdentifier(target)) continue;
        const src = initArr && i < initArr.elements.length ? initArr.elements[i] : undefined;
        if (src && isTaintedDynamicExecExpr(ts.isSpreadElement(src) ? src.expression : src)) {
          recordTaintedDynamicExec(target.text);
        }
      }
    }
  };

  const isTaintedContainerExpr = (expr) => {
    if (!expr) return false;
    const u = unwrapExpression(expr);
    if (ts.isIdentifier(u)) return isTaintedContainer(u.text);
    if (ts.isArrayLiteralExpression(u)) {
      return u.elements.some((el) =>
        containsForbiddenGlobalExpr(ts.isSpreadElement(el) ? el.expression : el),
      );
    }
    return false;
  };

  const isTaintedContainerElementReturnCall = (callExpr) => {
    if (!ts.isCallExpression(callExpr)) return false;
    const callee = unwrapExpression(callExpr.expression);
    let method;
    let base;
    if (ts.isPropertyAccessExpression(callee)) {
      method = callee.name.text;
      base = callee.expression;
    } else if (ts.isElementAccessExpression(callee)) {
      method = extractStaticString(callee.argumentExpression, scopeStack);
      base = callee.expression;
    } else {
      return false;
    }
    if (method === undefined || !CONTAINER_ELEMENT_RETURN_METHODS.has(method)) return false;
    return isTaintedContainerExpr(base);
  };

  const isProxyHandlerTaintingGlobal = (handlerExpr, visited = new Set()) => {
    if (!handlerExpr) return false;
    const h = unwrapExpression(handlerExpr);
    if (ts.isIdentifier(h)) {
      if (visited.has(h.text)) return false;
      visited.add(h.text);
      const bound = lookupObjectLiteralBinding(h.text);
      if (bound) return isProxyHandlerTaintingGlobal(bound, visited);
      return false;
    }
    if (!ts.isObjectLiteralExpression(h)) return false;
    for (const prop of h.properties) {
      if (ts.isSpreadAssignment(prop)) {
        if (isProxyHandlerTaintingGlobal(prop.expression, visited)) return true;
        continue;
      }
      const k = ts.isShorthandPropertyAssignment(prop)
        ? prop.name.text
        : extractStaticPropertyName(prop.name, scopeStack);
      if (k !== 'get' && k !== 'apply') continue;
      if (ts.isShorthandPropertyAssignment(prop) && isExprReturningGlobalFn(prop.name)) return true;
      if (ts.isPropertyAssignment(prop) && isExprReturningGlobalFn(prop.initializer)) return true;
      for (const ret of extractGetterReturnExprs(prop)) {
        if (containsForbiddenGlobalExpr(ret) || isExprReturningGlobalFn(ret)) return true;
      }
    }
    return false;
  };

  const isDynamicExecWrapperInvocation = (callExpr, depth = 0) => {
    if (!callExpr || depth > 8 || !ts.isCallExpression(callExpr)) return false;
    const callee = unwrapExpression(callExpr.expression);
    let method;
    if (ts.isPropertyAccessExpression(callee)) {
      method = callee.name.text;
    } else if (ts.isElementAccessExpression(callee)) {
      method = extractStaticString(callee.argumentExpression, scopeStack);
    } else {
      return false;
    }
    if (method === undefined || !DYNAMIC_EXEC_WRAPPERS.has(method)) return false;
    if (!callExpr.arguments || callExpr.arguments.length < 1) return false;
    const firstArg = callExpr.arguments[0];
    const argExpr = ts.isSpreadElement(firstArg) ? firstArg.expression : firstArg;
    return isTaintedDynamicExecExpr(argExpr, depth + 1);
  };

  const isTaintedDynamicExecExpr = (expr, depth = 0) => {
    if (!expr || depth > 8) return false;
    const u = unwrapExpression(expr);
    if (ts.isBinaryExpression(u)) {
      const op = u.operatorToken.kind;
      if (op === ts.SyntaxKind.CommaToken) {
        return isTaintedDynamicExecExpr(u.right, depth + 1);
      }
      if (
        op === ts.SyntaxKind.BarBarToken ||
        op === ts.SyntaxKind.AmpersandAmpersandToken ||
        op === ts.SyntaxKind.QuestionQuestionToken
      ) {
        return isTaintedDynamicExecExpr(u.left, depth + 1)
          || isTaintedDynamicExecExpr(u.right, depth + 1);
      }
    }
    if (ts.isConditionalExpression(u)) {
      return isTaintedDynamicExecExpr(u.whenTrue, depth + 1)
        || isTaintedDynamicExecExpr(u.whenFalse, depth + 1);
    }
    if (ts.isIdentifier(u)) return isTaintedDynamicExec(u.text);
    if (ts.isPropertyAccessExpression(u)) {
      if (u.name.text === 'constructor') {
        return isFunctionLikeConstructorReceiver(u.expression, depth + 1);
      }
      if (DYNAMIC_EXEC_WRAPPERS.has(u.name.text) && isTaintedDynamicExecExpr(u.expression, depth + 1)) {
        return true;
      }
      if (isForbiddenGlobalObjectBase(u.expression) && FORBIDDEN_DYNAMIC_EXEC_GLOBALS.has(u.name.text)) {
        return true;
      }
      if (
        ARRAY_DYNAMIC_EXEC_RETURN_METHODS.has(u.name.text) &&
        isDynamicExecArrayLike(u.expression, depth + 1)
      ) {
        return true;
      }
      const lookedUp = lookupObjectPropExpr(u.expression, u.name.text, depth + 1);
      if (lookedUp !== undefined && isTaintedDynamicExecExpr(lookedUp, depth + 1)) return true;
      return false;
    }
    if (ts.isElementAccessExpression(u)) {
      const key = extractStaticString(u.argumentExpression, scopeStack);
      if (key === 'constructor') {
        return isFunctionLikeConstructorReceiver(u.expression, depth + 1);
      }
      if (key !== undefined && DYNAMIC_EXEC_WRAPPERS.has(key) && isTaintedDynamicExecExpr(u.expression, depth + 1)) {
        return true;
      }
      if (isForbiddenGlobalObjectBase(u.expression) && key !== undefined && FORBIDDEN_DYNAMIC_EXEC_GLOBALS.has(key)) {
        return true;
      }
      const base = unwrapExpression(u.expression);
      if (ts.isArrayLiteralExpression(base)) {
        const idx = evalStaticNumber(u.argumentExpression);
        if (Number.isInteger(idx) && idx >= 0 && idx < base.elements.length) {
          const el = base.elements[idx];
          return isTaintedDynamicExecExpr(ts.isSpreadElement(el) ? el.expression : el, depth + 1);
        }
        return base.elements.some((el) =>
          isTaintedDynamicExecExpr(ts.isSpreadElement(el) ? el.expression : el, depth + 1),
        );
      }
      if (isDynamicExecArrayLike(base, depth + 1)) return true;
      if (key !== undefined) {
        const lookedUp = lookupObjectPropExpr(base, key, depth + 1);
        if (lookedUp !== undefined && isTaintedDynamicExecExpr(lookedUp, depth + 1)) return true;
      }
      return false;
    }
    if (ts.isCallExpression(u)) {
      const callee = unwrapExpression(u.expression);
      if (isConstructorAccess(callee)) {
        return true;
      }
      if (isDynamicExecWrapperInvocation(u, depth + 1)) {
        return true;
      }
      if (ts.isIdentifier(callee)) {
        if (isDynamicExecFactory(callee.text)) return true;
        if (isTaintedDynamicExec(callee.text)) return true;
      }
      if (isTaintedDynamicExecExpr(callee, depth + 1)) return true;
      if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) {
        const method = ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : extractStaticString(callee.argumentExpression, scopeStack);
        if (
          method !== undefined &&
          ARRAY_DYNAMIC_EXEC_RETURN_METHODS.has(method) &&
          isDynamicExecArrayLike(callee.expression, depth + 1)
        ) {
          return true;
        }
      }
      const fnNode = ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)
        ? callee
        : ts.isIdentifier(callee)
          ? lookupFunctionBinding(callee.text)
          : undefined;
      if (
        fnNode &&
        isIdentityFnReturningTaintedArg(fnNode, u.arguments, (arg) =>
          isTaintedDynamicExecExpr(arg, depth + 1))
      ) {
        return true;
      }
      return false;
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
    if (newExpr.arguments.length >= 2 && isProxyHandlerTaintingGlobal(newExpr.arguments[1])) {
      return true;
    }
    return false;
  };

  const isForbiddenGlobalObjectBase = (expr, depth = 0) => {
    if (!expr || depth > 8) return false;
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
      const lookedUp = lookupObjectPropExpr(u.expression, u.name.text, depth + 1);
      if (lookedUp !== undefined && isForbiddenGlobalObjectBase(lookedUp, depth + 1)) {
        return true;
      }
      return (
        isForbiddenGlobalObjectBase(u.expression, depth + 1) &&
        FORBIDDEN_GLOBAL_OBJECT_BASES.has(u.name.text)
      );
    }
    if (ts.isElementAccessExpression(u)) {
      const baseExpr = unwrapExpression(u.expression);
      const key = extractStaticString(u.argumentExpression, scopeStack);
      if (ts.isIdentifier(baseExpr) && key !== undefined && isTaintedMember(baseExpr.text, key)) {
        return true;
      }
      if (isTaintedContainerExpr(u.expression)) return true;
      if (key !== undefined) {
        const lookedUp = lookupObjectPropExpr(u.expression, key, depth + 1);
        if (lookedUp !== undefined && isForbiddenGlobalObjectBase(lookedUp, depth + 1)) {
          return true;
        }
      }
      return (
        isForbiddenGlobalObjectBase(u.expression, depth + 1) &&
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
      if (ts.isIdentifier(callee)) {
        if (isFnReturningGlobal(callee.text)) return true;
        const fnNode = lookupFunctionBinding(callee.text);
        if (fnNode && isIdentityFnReturningTaintedArg(fnNode, u.arguments, isForbiddenGlobalObjectBase)) {
          return true;
        }
      } else if (
        (ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)) &&
        isIdentityFnReturningTaintedArg(callee, u.arguments, isForbiddenGlobalObjectBase)
      ) {
        return true;
      }
      if (isTaintedContainerElementReturnCall(u)) return true;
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

  const isPromiseTaintedResult = (receiverExpr) => {
    const c = unwrapExpression(receiverExpr);
    if (!ts.isCallExpression(c)) return false;
    const pcallee = unwrapExpression(c.expression);
    let method;
    if (ts.isPropertyAccessExpression(pcallee)) {
      const recv = unwrapExpression(pcallee.expression);
      if (!(ts.isIdentifier(recv) && recv.text === 'Promise' && !isLocallyBound('Promise'))) {
        return false;
      }
      method = pcallee.name.text;
    } else if (ts.isElementAccessExpression(pcallee)) {
      const recv = unwrapExpression(pcallee.expression);
      if (!(ts.isIdentifier(recv) && recv.text === 'Promise' && !isLocallyBound('Promise'))) {
        return false;
      }
      method = extractStaticString(pcallee.argumentExpression, scopeStack);
    } else {
      return false;
    }
    if (method === 'resolve') {
      if (!c.arguments || c.arguments.length < 1) return false;
      const arg0 = unwrapExpression(c.arguments[0]);
      return containsForbiddenGlobalExpr(arg0) || isTaintedContainerExpr(arg0);
    }
    if (method === 'all') {
      if (!c.arguments || c.arguments.length < 1) return false;
      const arg0 = unwrapExpression(c.arguments[0]);
      if (ts.isArrayLiteralExpression(arg0)) {
        return arg0.elements.some((el) =>
          containsForbiddenGlobalExpr(ts.isSpreadElement(el) ? el.expression : el),
        );
      }
      return (
        containsForbiddenGlobalExpr(arg0) ||
        isTaintedContainerExpr(arg0) ||
        (ts.isIdentifier(arg0) && isTaintedContainer(arg0.text))
      );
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
        if (ts.isIdentifier(arg0)) {
          const propMap = buildObjectLiteralPropMap(arg0);
          if (propMap.size > 0) return Array.from(propMap.values());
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

  const buildObjectLiteralPropMap = (expr, depth = 0, visited = new Set()) => {
    const propMap = new Map();
    if (!expr || depth > 8) return propMap;
    const u = unwrapExpression(expr);
    if (!u || visited.has(u)) return propMap;

    if (ts.isIdentifier(u)) {
      const bound = lookupObjectLiteralBinding(u.text);
      if (!bound) return propMap;
      visited.add(u);
      try {
        return buildObjectLiteralPropMap(bound, depth + 1, visited);
      } finally {
        visited.delete(u);
      }
    }

    if (ts.isCallExpression(u)) {
      const assignMethod = matchStaticMemberCall(u.expression, 'Object', new Set(['assign']), scopeStack);
      if (assignMethod === null) return propMap;
      visited.add(u);
      try {
        for (const arg of u.arguments) {
          const argExpr = ts.isSpreadElement(arg) ? arg.expression : arg;
          for (const [sk, sv] of buildObjectLiteralPropMap(argExpr, depth + 1, visited)) {
            propMap.set(sk, sv);
          }
        }
        return propMap;
      } finally {
        visited.delete(u);
      }
    }

    if (!ts.isObjectLiteralExpression(u)) return propMap;

    visited.add(u);
    try {
      for (const prop of u.properties) {
        if (ts.isSpreadAssignment(prop)) {
          for (const [sk, sv] of buildObjectLiteralPropMap(prop.expression, depth + 1, visited)) {
            propMap.set(sk, sv);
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
    } finally {
      visited.delete(u);
    }
  };

  const lookupObjectPropExpr = (expr, propName, depth = 0) => {
    if (!expr || depth > 8 || propName === undefined) return undefined;
    const u = unwrapExpression(expr);
    if (ts.isObjectLiteralExpression(u)) {
      return buildObjectLiteralPropMap(u, depth + 1).get(propName);
    }
    if (ts.isIdentifier(u)) {
      const bound = lookupObjectLiteralBinding(u.text);
      if (bound) return lookupObjectPropExpr(bound, propName, depth + 1);
      return undefined;
    }
    if (ts.isCallExpression(u)) {
      const assignMethod = matchStaticMemberCall(u.expression, 'Object', new Set(['assign']), scopeStack);
      if (assignMethod !== null) {
        let found;
        for (const arg of u.arguments) {
          if (ts.isSpreadElement(arg)) continue;
          const value = lookupObjectPropExpr(arg, propName, depth + 1);
          if (value !== undefined) found = value;
        }
        return found;
      }
      return undefined;
    }
    if (ts.isPropertyAccessExpression(u)) {
      const parent = lookupObjectPropExpr(u.expression, u.name.text, depth + 1);
      if (parent === undefined) return undefined;
      return lookupObjectPropExpr(parent, propName, depth + 1);
    }
    if (ts.isElementAccessExpression(u)) {
      const parentKey = extractStaticString(u.argumentExpression, scopeStack);
      if (parentKey === undefined) return undefined;
      const parent = lookupObjectPropExpr(u.expression, parentKey, depth + 1);
      if (parent === undefined) return undefined;
      return lookupObjectPropExpr(parent, propName, depth + 1);
    }
    return undefined;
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
      const propMap = init ? buildObjectLiteralPropMap(init) : undefined;
      for (const el of p.elements) {
        if (el.dotDotDotToken) {
          if (init && isForbiddenGlobalObjectBase(init)) {
            for (const name of collectBindingIdentifiers(el.name, [])) {
              recordGlobalAlias(name);
            }
          }
          continue;
        }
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
      const propMap = init ? buildObjectLiteralPropMap(init) : undefined;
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
      if (init && ts.isIdentifier(init) && isTaintedContainer(init.text)) {
        for (const el of p.elements) {
          if (!ts.isBindingElement(el)) continue;
          const names = new Set();
          collectBindingNames(el.name, names);
          for (const name of names) recordGlobalAlias(name);
        }
      }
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
      if (init && ts.isIdentifier(init) && isTaintedContainer(init.text)) {
        for (const el of p.elements) {
          const target = unwrapExpression(el);
          if (ts.isIdentifier(target)) recordGlobalAlias(target.text);
        }
      }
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
        taintedThis: false,
        ownThisBinding: hasOwnThisBinding(node),
        stringConsts: new Map(),
        stringArrayConsts: new Map(),
        numericConsts: new Map(),
        stringFactories: new Map(),
        functionBindings: new Map(),
        builtinAliases: new Map(),
        fnReturningGlobal: new Set(),
        fnReturningImportMeta: new Set(),
        objectLiteralBindings: new Map(),
        taintedMembers: new Map(),
        taintedContainers: new Set(),
        taintedDynamicExecIds: new Set(),
        taintedDynamicExecContainers: new Set(),
        dynamicExecFactoryIds: new Set(),
        taintedRequireIds: new Set(),
        taintedCreateRequireIds: new Set(),
        taintedProcessIds: new Set(),
        taintedReflectGetIds: new Set(),
        taintedImportMetaIds: new Set(),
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
    } else if (
      !isTestFile &&
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression) &&
      isForbiddenEngineImportSpecifier(node.moduleReference.expression.text)
    ) {
      report(node, `import = require(${JSON.stringify(node.moduleReference.expression.text)})`);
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
      const returnExprs = extractReturnExprsFromBody(node.body);
      if (returnExprs.some((r) => containsForbiddenGlobalExpr(r))) {
        recordFnReturningGlobal(node.name.text, true);
      }
      if (returnExprs.some((r) => isImportMetaExpr(r))) {
        recordFnReturningImportMeta(node.name.text, true);
      }
      recordFunctionBinding(node.name.text, node, true);
      if (returnExprs.some((r) => isTaintedDynamicExecExpr(r))) {
        recordScopedSet('dynamicExecFactoryIds', node.name.text);
      }
      const strVal = getStringFactoryValue(node);
      if (strVal !== undefined) recordStringFactory(node.name.text, strVal, true);
    }

    if (ts.isVariableDeclaration(node) && node.initializer) {
      const isConst =
        node.parent &&
        ts.isVariableDeclarationList(node.parent) &&
        (node.parent.flags & ts.NodeFlags.Const) !== 0;
      if (ts.isIdentifier(node.name)) {
        const init = unwrapExpression(node.initializer);
        const strVal = extractStaticString(node.initializer, scopeStack);
        if (strVal !== undefined) recordStringConst(node.name.text, strVal);
        else deleteStringConst(node.name.text);
        const strArrVal = extractStaticStringArray(node.initializer, scopeStack);
        if (strArrVal !== undefined) recordStringArrayConst(node.name.text, strArrVal);
        else deleteStringArrayConst(node.name.text);
        if (isConst) {
          const numVal = evalStaticNumber(node.initializer);
          if (numVal !== undefined) recordNumericConst(node.name.text, numVal);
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
        if (isRequireAliasExpr(node.initializer)) {
          recordScopedSet('taintedRequireIds', node.name.text);
        }
        if (ts.isIdentifier(init) && init.text === 'createRequire') {
          recordScopedSet('taintedCreateRequireIds', node.name.text);
        }
        if (isImportMetaExpr(node.initializer)) {
          recordScopedSet('taintedImportMetaIds', node.name.text);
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
          if (init.elements.some((el) =>
            isTaintedDynamicExecExpr(ts.isSpreadElement(el) ? el.expression : el))) {
            recordScopedSet('taintedDynamicExecContainers', node.name.text);
          }
        }
        if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
          recordFunctionBinding(node.name.text, init);
          const returnExprs = extractReturnExprsFromBody(init.body);
          if (returnExprs.some((r) => containsForbiddenGlobalExpr(r))) {
            recordFnReturningGlobal(node.name.text);
          }
          if (returnExprs.some((r) => isImportMetaExpr(r))) {
            recordFnReturningImportMeta(node.name.text);
          }
          if (returnExprs.some((r) => isTaintedDynamicExecExpr(r))) {
            recordScopedSet('dynamicExecFactoryIds', node.name.text);
          }
          const strFactoryVal = getStringFactoryValue(init);
          if (strFactoryVal !== undefined) recordStringFactory(node.name.text, strFactoryVal);
        }
      }
      trackGlobalAliasesFromBinding(node.name, node.initializer);
      trackDynamicExecFromBinding(node.name, node.initializer);
    } else if (ts.isParameter(node) && node.initializer) {
      trackGlobalAliasesFromBinding(node.name, node.initializer);
    }

    if (ts.isPropertyAccessExpression(node)) {
      const base = unwrapExpression(node.expression);
      const prop = node.name.text;
      if (isProcessExpr(base) && (prop === 'mainModule' || prop === 'getBuiltinModule')) {
        report(node, `process.${prop}`);
      } else if (isImportMetaExpr(base) && prop === 'resolve') {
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
      } else if (
        base.kind === ts.SyntaxKind.ThisKeyword &&
        isTaintedThisContext() &&
        FORBIDDEN_GLOBAL_PROPS.has(prop)
      ) {
        report(node, `this.${prop}`);
      }
    } else if (ts.isElementAccessExpression(node)) {
      const base = unwrapExpression(node.expression);
      const key = extractStaticString(node.argumentExpression, scopeStack);
      const keyCandidates = extractStaticStringCandidates(node.argumentExpression, scopeStack);
      if (isProcessExpr(base) && (key === 'mainModule' || key === 'getBuiltinModule')) {
        report(node, `process[${JSON.stringify(key)}]`);
      } else if (isImportMetaExpr(base) && key === 'resolve') {
        report(node, 'import.meta["resolve"]');
      } else if (isForbiddenGlobalObjectBase(base) && keyCandidates.some((candidate) => FORBIDDEN_GLOBAL_PROPS.has(candidate))) {
        const matched = keyCandidates.find((candidate) => FORBIDDEN_GLOBAL_PROPS.has(candidate));
        report(node, `${formatGlobalBaseLabel(base)}[${JSON.stringify(matched)}]`);
      } else if (base.kind === ts.SyntaxKind.ThisKeyword && isTaintedThisContext()) {
        const matched = keyCandidates.find((candidate) => FORBIDDEN_GLOBAL_PROPS.has(candidate));
        if (matched !== undefined) report(node, `this[${JSON.stringify(matched)}]`);
        else if (keyCandidates.length === 0) report(node, 'this[<dynamic>]');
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
        const pm = buildObjectLiteralPropMap(initObj);
        if (pm.size > 0) {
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
            if (!ts.isBindingElement(el)) continue;
            const propKey = extractStaticPropertyName(el.propertyName ?? el.name, scopeStack);
            if (propKey && FORBIDDEN_GLOBAL_SELF_PROPS.has(propKey) && ts.isIdentifier(el.name)) {
              recordGlobalAlias(el.name.text);
            }
            if (propKey === 'require' && ts.isIdentifier(el.name)) {
              recordScopedSet('taintedRequireIds', el.name.text);
            }
          }
        }
        if (isProcessExpr(parent.initializer)) {
          for (const el of node.elements) {
            if (!ts.isBindingElement(el)) continue;
            const propKey = extractStaticPropertyName(el.propertyName ?? el.name, scopeStack);
            if (propKey === 'getBuiltinModule' || propKey === 'mainModule') {
              report(el, `process.${propKey} (destructure)`);
            }
          }
        }
        if (isImportMetaExpr(parent.initializer)) {
          for (const el of node.elements) {
            if (!ts.isBindingElement(el)) continue;
            const propKey = extractStaticPropertyName(el.propertyName ?? el.name, scopeStack);
            if (propKey === 'resolve') {
              report(el, 'import.meta.resolve (destructure)');
            }
          }
        }
      }
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.EqualsToken) {
        trackGlobalAliasesFromBinding(unwrapExpression(node.left), node.right);
        trackDynamicExecFromBinding(unwrapExpression(node.left), node.right);
      }
      const lhs = unwrapExpression(node.left);
      if (ts.isIdentifier(lhs)) {
        if (op === ts.SyntaxKind.EqualsToken) {
          const builtinTarget = resolveBuiltinName(node.right, scopeStack);
          if (builtinTarget !== null) recordBuiltinAlias(lhs.text, builtinTarget);
          if (isTaintedDynamicExecExpr(node.right)) recordTaintedDynamicExec(lhs.text);
          if (isProcessExpr(node.right)) recordScopedSet('taintedProcessIds', lhs.text);
          if (isReflectGetExpr(node.right)) recordScopedSet('taintedReflectGetIds', lhs.text);
          if (isRequireAliasExpr(node.right)) recordScopedSet('taintedRequireIds', lhs.text);
          if (isImportMetaExpr(node.right)) {
            recordScopedSet('taintedImportMetaIds', lhs.text);
          }
          const rhs = unwrapExpression(node.right);
          if (ts.isArrowFunction(rhs) || ts.isFunctionExpression(rhs)) {
            recordFunctionBinding(lhs.text, rhs);
            const returnExprs = extractReturnExprsFromBody(rhs.body);
            if (returnExprs.some((r) => isImportMetaExpr(r))) {
              recordFnReturningImportMeta(lhs.text);
            }
            if (returnExprs.some((r) => isTaintedDynamicExecExpr(r))) {
              recordScopedSet('dynamicExecFactoryIds', lhs.text);
            }
            const strFactoryVal = getStringFactoryValue(rhs);
            if (strFactoryVal !== undefined) recordStringFactory(lhs.text, strFactoryVal);
          }
        }
        if (op === ts.SyntaxKind.EqualsToken) {
          const rhsStr = extractStaticString(node.right, scopeStack);
          if (rhsStr !== undefined) recordStringConst(lhs.text, rhsStr);
          else deleteStringConst(lhs.text);
          deleteStringArrayConst(lhs.text);
        } else if (op === ts.SyntaxKind.PlusEqualsToken) {
          const prevStr = lookupStringConst(lhs.text);
          const rhsStr = extractStaticString(node.right, scopeStack);
          if (prevStr !== undefined && rhsStr !== undefined) {
            recordStringConst(lhs.text, prevStr + rhsStr);
          } else {
            deleteStringConst(lhs.text);
          }
          deleteStringArrayConst(lhs.text);
        } else {
          deleteStringConst(lhs.text);
          deleteStringArrayConst(lhs.text);
        }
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
      const ctorExpr = unwrapExpression(node.expression);
      const isSafeThisConstructorClone =
        isConstructorAccess(ctorExpr) &&
        unwrapExpression(ctorExpr.expression).kind === ts.SyntaxKind.ThisKeyword &&
        (!node.arguments || node.arguments.length === 0);
      if (isConstructorAccess(ctorExpr) && !isSafeThisConstructorClone) {
        report(node, 'new (x.constructor)(...)');
      }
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
        isImportMetaExpr(callee.expression) &&
        ((ts.isPropertyAccessExpression(callee) && callee.name.text === 'resolve') ||
          (ts.isElementAccessExpression(callee) &&
            extractStaticString(callee.argumentExpression, scopeStack) === 'resolve'))
      ) {
        const spec = extractStaticString(node.arguments[0], scopeStack);
        if (spec === undefined || isForbiddenEngineImportSpecifier(spec)) {
          report(node, 'import.meta.resolve(...)');
        }
      } else if (isTaintedDynamicExecExpr(callee) || isDynamicExecWrapperInvocation(node)) {
        report(node, 'dynamic code execution (eval/Function)');
      } else {
        if (
          ts.isPropertyAccessExpression(callee) &&
          (callee.name.text === 'push' || callee.name.text === 'unshift' || callee.name.text === 'splice')
        ) {
          const arrBase = unwrapExpression(callee.expression);
          if (ts.isIdentifier(arrBase)) {
            if (node.arguments.some((arg) => containsForbiddenGlobalExpr(arg))) {
              recordTaintedContainer(arrBase.text);
            }
            if (node.arguments.some((arg) =>
              isTaintedDynamicExecExpr(ts.isSpreadElement(arg) ? arg.expression : arg))) {
              recordScopedSet('taintedDynamicExecContainers', arrBase.text);
            }
          }
        }
        const isThenCall =
          (ts.isPropertyAccessExpression(callee) && callee.name.text === 'then') ||
          (ts.isElementAccessExpression(callee) &&
            extractStaticString(callee.argumentExpression, scopeStack) === 'then');
        if (isThenCall && isPromiseTaintedResult(callee.expression)) {
          const cb = node.arguments[0] ? unwrapExpression(node.arguments[0]) : undefined;
          if (cb && (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb))) {
            const cbBindings = new Set();
            const cbAliases = new Set();
            for (const param of cb.parameters) {
              for (const name of collectBindingIdentifiers(param.name, [])) {
                cbBindings.add(name);
              }
            }
            const firstParam = cb.parameters[0];
            if (firstParam) {
              for (const name of collectBindingIdentifiers(firstParam.name, [])) {
                cbAliases.add(name);
              }
            }
            visit(callee.expression);
            scopeStack.push({
              bindings: cbBindings,
              globalAliases: cbAliases,
              taintedThis: false,
              ownThisBinding: ts.isFunctionExpression(cb),
              stringConsts: new Map(),
              stringArrayConsts: new Map(),
              numericConsts: new Map(),
              stringFactories: new Map(),
              functionBindings: new Map(),
              builtinAliases: new Map(),
              fnReturningGlobal: new Set(),
              fnReturningImportMeta: new Set(),
              objectLiteralBindings: new Map(),
              taintedMembers: new Map(),
              taintedContainers: new Set(),
              taintedDynamicExecIds: new Set(),
              taintedDynamicExecContainers: new Set(),
              dynamicExecFactoryIds: new Set(),
              taintedRequireIds: new Set(),
              taintedCreateRequireIds: new Set(),
              taintedProcessIds: new Set(),
              taintedReflectGetIds: new Set(),
              taintedImportMetaIds: new Set(),
            });
            for (const param of cb.parameters) {
              if (param.initializer) visit(param.initializer);
            }
            visit(cb.body);
            scopeStack.pop();
            for (let i = 1; i < node.arguments.length; i++) {
              visit(node.arguments[i]);
            }
            if (pushedScope) scopeStack.pop();
            return;
          }
        }
        if (ts.isPropertyAccessExpression(callee) && ARRAY_HOF_METHODS.has(callee.name.text)) {
          const methodName = callee.name.text;
          const isReduce = methodName === 'reduce' || methodName === 'reduceRight';
          const arrBase = unwrapExpression(callee.expression);
          const isTaintedArr =
            (ts.isIdentifier(arrBase) && isTaintedContainer(arrBase.text)) ||
            containsForbiddenGlobalExpr(arrBase);
          const initArg = isReduce && node.arguments.length >= 2
            ? unwrapExpression(node.arguments[1])
            : undefined;
          const isInitTainted = Boolean(initArg && containsForbiddenGlobalExpr(initArg));
          const thisArgTainted =
            !isReduce &&
            node.arguments.length >= 2 &&
            containsForbiddenGlobalExpr(node.arguments[1]);
          const cb = node.arguments[0] ? unwrapExpression(node.arguments[0]) : undefined;
          const isFnCb = Boolean(cb && (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb)));
          if (isFnCb && (isTaintedArr || isInitTainted || thisArgTainted)) {
            const paramIndices = isReduce ? [0, 1] : [0];
            const cbBindings = new Set();
            const cbAliases = new Set();
            for (const param of cb.parameters) {
              for (const name of collectBindingIdentifiers(param.name, [])) {
                cbBindings.add(name);
              }
            }
            for (const idx of paramIndices) {
              const param = cb.parameters[idx];
              if (!param) continue;
              if (isTaintedArr || (isReduce && isInitTainted && idx === 0)) {
                for (const name of collectBindingIdentifiers(param.name, [])) {
                  cbAliases.add(name);
                }
              }
            }
            if (isReduce && isInitTainted) {
              const accParam = cb.parameters[0];
              if (accParam) {
                for (const name of collectBindingIdentifiers(accParam.name, [])) {
                  cbAliases.add(name);
                }
              }
            }
            // [구간 1] 외부 스코프: 수신자(callee.expression) 먼저 방문 — getArr(globalThis.document).forEach(...) 우회 차단
            visit(callee.expression);
            // [구간 2] 콜백 내부 스코프: 파라미터 기본값 및 콜백 본문 방문
            scopeStack.push({
              bindings: cbBindings,
              globalAliases: cbAliases,
              taintedThis: thisArgTainted && ts.isFunctionExpression(cb),
              ownThisBinding: ts.isFunctionExpression(cb),
              stringConsts: new Map(),
              stringArrayConsts: new Map(),
              numericConsts: new Map(),
              stringFactories: new Map(),
              functionBindings: new Map(),
              builtinAliases: new Map(),
              fnReturningGlobal: new Set(),
              fnReturningImportMeta: new Set(),
              objectLiteralBindings: new Map(),
              taintedMembers: new Map(),
              taintedContainers: new Set(),
              taintedDynamicExecIds: new Set(),
              taintedDynamicExecContainers: new Set(),
              dynamicExecFactoryIds: new Set(),
              taintedRequireIds: new Set(),
              taintedCreateRequireIds: new Set(),
              taintedProcessIds: new Set(),
              taintedReflectGetIds: new Set(),
              taintedImportMetaIds: new Set(),
            });
            for (const param of cb.parameters) {
              if (param.initializer) visit(param.initializer);
            }
            visit(cb.body);
            scopeStack.pop();
            // [구간 3] 외부 스코프: thisArg / reduce initialValue 등 후속 인자 방문 — 콜백 파라미터 섀도잉 오탐 방지
            for (let i = 1; i < node.arguments.length; i++) {
              visit(node.arguments[i]);
            }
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
    } else if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      if (node.heritageClauses) {
        for (const clause of node.heritageClauses) {
          if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
          for (const exprWithTypeArgs of clause.types) {
            const base = unwrapExpression(exprWithTypeArgs.expression);
            if (
              (ts.isIdentifier(base) && base.text === 'Function') ||
              isTaintedDynamicExecExpr(base)
            ) {
              report(exprWithTypeArgs, 'class extends Function');
            }
          }
        }
      }
    } else if (ts.isIdentifier(node)) {
      if (FORBIDDEN_IDENTIFIERS.has(node.text) && !isNonReferenceGlobalIdentifier(node)) {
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
console.log('✓ 엔진 계층 DOM 참조 없음 (0 violations, AST 정적 감시 통과)');
