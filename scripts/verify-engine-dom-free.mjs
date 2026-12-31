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
const FORBIDDEN_GLOBAL_PROPS = new Set([
  ...FORBIDDEN_REFERENCE_GLOBALS,
  ...FORBIDDEN_IDENTIFIERS,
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

function extractStaticString(expr) {
  if (!expr) return undefined;
  const unwrapped = unwrapExpression(expr);
  if (ts.isStringLiteral(unwrapped) || ts.isNoSubstitutionTemplateLiteral(unwrapped)) {
    return unwrapped.text;
  }
  if (
    ts.isBinaryExpression(unwrapped) &&
    unwrapped.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    const left = extractStaticString(unwrapped.left);
    const right = extractStaticString(unwrapped.right);
    if (left !== undefined && right !== undefined) return left + right;
  }
  if (ts.isTemplateExpression(unwrapped)) {
    let out = unwrapped.head.text;
    for (const span of unwrapped.templateSpans) {
      const part = extractStaticString(span.expression);
      if (part === undefined) return undefined;
      out += part + span.literal.text;
    }
    return out;
  }
  return undefined;
}

function extractStaticPropertyName(nameNode) {
  if (!nameNode) return undefined;
  if (ts.isIdentifier(nameNode)) return nameNode.text;
  if (ts.isStringLiteral(nameNode) || ts.isNoSubstitutionTemplateLiteral(nameNode)) {
    return nameNode.text;
  }
  if (ts.isComputedPropertyName(nameNode)) {
    return extractStaticString(nameNode.expression);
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
      return (
        isForbiddenGlobalObjectBase(u.expression) &&
        FORBIDDEN_GLOBAL_OBJECT_BASES.has(u.name.text)
      );
    }
    if (ts.isElementAccessExpression(u)) {
      const key = extractStaticString(u.argumentExpression);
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
    return false;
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
        const key = extractStaticPropertyName(el.propertyName ?? el.name);
        if (key && FORBIDDEN_GLOBAL_PROPS.has(key)) {
          report(el, `${baseLabel}.${key} (destructure)`);
        }
      }
    } else if (ts.isObjectLiteralExpression(pattern)) {
      for (const prop of pattern.properties) {
        if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) continue;
        const key = extractStaticPropertyName(prop.name);
        if (key && FORBIDDEN_GLOBAL_PROPS.has(key)) {
          report(prop, `${baseLabel}.${key} (destructure)`);
        }
      }
    }
  };

  const buildObjectLiteralPropMap = (obj) => {
    const propMap = new Map();
    for (const prop of obj.properties) {
      if (ts.isPropertyAssignment(prop)) {
        const k = extractStaticPropertyName(prop.name);
        if (k !== undefined) propMap.set(k, prop.initializer);
      } else if (ts.isShorthandPropertyAssignment(prop)) {
        propMap.set(prop.name.text, prop.name);
      }
    }
    return propMap;
  };

  const trackGlobalAliasesFromBinding = (pattern, initExpr) => {
    if (!pattern || !initExpr) return;
    const p = unwrapExpression(pattern);
    if (ts.isIdentifier(p)) {
      if (isForbiddenGlobalObjectBase(initExpr)) recordGlobalAlias(p.text);
      return;
    }
    const init = unwrapExpression(initExpr);
    if (ts.isObjectBindingPattern(p)) {
      if (isForbiddenGlobalObjectBase(init)) {
        checkGlobalObjectDestructure(p, init);
      }
      if (ts.isObjectLiteralExpression(init)) {
        const propMap = buildObjectLiteralPropMap(init);
        for (const el of p.elements) {
          const k = extractStaticPropertyName(el.propertyName ?? el.name);
          if (k !== undefined && propMap.has(k)) {
            trackGlobalAliasesFromBinding(el.name, propMap.get(k));
          }
        }
      }
      return;
    }
    if (ts.isObjectLiteralExpression(p)) {
      if (isForbiddenGlobalObjectBase(init)) {
        checkGlobalObjectDestructure(p, init);
      }
      if (ts.isObjectLiteralExpression(init)) {
        const propMap = buildObjectLiteralPropMap(init);
        for (const prop of p.properties) {
          if (ts.isPropertyAssignment(prop)) {
            const k = extractStaticPropertyName(prop.name);
            if (k !== undefined && propMap.has(k)) {
              trackGlobalAliasesFromBinding(prop.initializer, propMap.get(k));
            }
          } else if (ts.isShorthandPropertyAssignment(prop)) {
            const k = prop.name.text;
            if (propMap.has(k)) {
              trackGlobalAliasesFromBinding(prop.name, propMap.get(k));
            }
          }
        }
      }
      return;
    }
    if (ts.isArrayBindingPattern(p) && ts.isArrayLiteralExpression(init)) {
      for (let i = 0; i < p.elements.length; i++) {
        const el = p.elements[i];
        if (ts.isBindingElement(el) && i < init.elements.length) {
          trackGlobalAliasesFromBinding(el.name, init.elements[i]);
        }
      }
      return;
    }
    if (ts.isArrayLiteralExpression(p) && ts.isArrayLiteralExpression(init)) {
      for (let i = 0; i < p.elements.length; i++) {
        if (i < init.elements.length) {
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
      scopeStack.push({ bindings, globalAliases: new Set() });
    }

    if (ts.isVariableDeclaration(node) && node.initializer) {
      trackGlobalAliasesFromBinding(node.name, node.initializer);
    }

    if (ts.isPropertyAccessExpression(node)) {
      const base = unwrapExpression(node.expression);
      const prop = node.name.text;
      if (
        ts.isIdentifier(base) &&
        FORBIDDEN_MEMBER_ACCESS_BASES.has(base.text) &&
        (base.text === 'window' || base.text === 'document' || !isLocallyBound(base.text))
      ) {
        report(node, `${base.text}.${prop}`);
      } else if (isForbiddenGlobalObjectBase(base) && FORBIDDEN_GLOBAL_PROPS.has(prop)) {
        report(node, `${formatGlobalBaseLabel(base)}.${prop}`);
      } else if ((prop === 'window' || prop === 'document') && !ts.isIdentifier(base)) {
        report(node, `expr.${prop}`);
      } else if (prop === 'items' && !node.questionDotToken) {
        report(node, '.items');
      }
    } else if (ts.isElementAccessExpression(node)) {
      const base = unwrapExpression(node.expression);
      const key = extractStaticString(node.argumentExpression);
      if (isForbiddenGlobalObjectBase(base) && key !== undefined && FORBIDDEN_GLOBAL_PROPS.has(key)) {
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
      }
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      trackGlobalAliasesFromBinding(unwrapExpression(node.left), node.right);
    } else if (ts.isForOfStatement(node)) {
      const iter = unwrapExpression(node.expression);
      if (ts.isArrayLiteralExpression(iter)) {
        for (const el of iter.elements) {
          if (ts.isVariableDeclarationList(node.initializer)) {
            for (const decl of node.initializer.declarations) {
              trackGlobalAliasesFromBinding(decl.name, el);
            }
          } else {
            trackGlobalAliasesFromBinding(unwrapExpression(node.initializer), el);
          }
        }
      }
    } else if (ts.isCallExpression(node)) {
      const callee = unwrapExpression(node.expression);
      const isReflectGet =
        (ts.isPropertyAccessExpression(callee) &&
          ts.isIdentifier(unwrapExpression(callee.expression)) &&
          unwrapExpression(callee.expression).text === 'Reflect' &&
          callee.name.text === 'get') ||
        (ts.isElementAccessExpression(callee) &&
          ts.isIdentifier(unwrapExpression(callee.expression)) &&
          unwrapExpression(callee.expression).text === 'Reflect' &&
          extractStaticString(callee.argumentExpression) === 'get');
      if (
        isReflectGet &&
        node.arguments.length >= 2 &&
        isForbiddenGlobalObjectBase(node.arguments[0])
      ) {
        const key = extractStaticString(node.arguments[1]);
        if (key !== undefined && FORBIDDEN_GLOBAL_PROPS.has(key)) {
          report(node, `Reflect.get(global, ${JSON.stringify(key)})`);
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
