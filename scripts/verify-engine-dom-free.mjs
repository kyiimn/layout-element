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

const FORBIDDEN_GLOBAL_PROPS = new Set([
  'window',
  'document',
  'navigator',
  'location',
  'screen',
  'localStorage',
  'sessionStorage',
  'Image',
]);
const FORBIDDEN_GLOBAL_OBJECT_BASES = new Set(['globalThis', 'self']);
const FORBIDDEN_MEMBER_ACCESS_BASES = new Set([
  'window',
  'document',
  'navigator',
  'location',
  'screen',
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
  'MutationObserver',
  'IntersectionObserver',
  'ResizeObserver',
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

function isNonReferenceWindowOrDocument(node) {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isPropertySignature(parent) && parent.name === node) return true;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
  if (ts.isPropertyDeclaration(parent) && parent.name === node) return true;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return true;
  if (ts.isMethodDeclaration(parent) && parent.name === node) return true;
  if (ts.isMethodSignature(parent) && parent.name === node) return true;
  if (ts.isBindingElement(parent) && parent.propertyName === node) return true;
  if (ts.isImportSpecifier(parent) && parent.propertyName === node) return true;
  if (ts.isExportSpecifier(parent) && parent.name === node) return true;
  return false;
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

  const checkGlobalObjectDestructure = (pattern, initExpr) => {
    const init = unwrapExpression(initExpr);
    if (!ts.isIdentifier(init) || !FORBIDDEN_GLOBAL_OBJECT_BASES.has(init.text)) return;
    if (ts.isObjectBindingPattern(pattern)) {
      for (const el of pattern.elements) {
        const key = extractStaticPropertyName(el.propertyName ?? el.name);
        if (key && FORBIDDEN_GLOBAL_PROPS.has(key)) {
          report(el, `${init.text}.${key} (destructure)`);
        }
      }
    } else if (ts.isObjectLiteralExpression(pattern)) {
      for (const prop of pattern.properties) {
        if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) continue;
        const key = extractStaticPropertyName(prop.name);
        if (key && FORBIDDEN_GLOBAL_PROPS.has(key)) {
          report(prop, `${init.text}.${key} (destructure)`);
        }
      }
    }
  };

  const visit = (node) => {
    if (ts.isPropertyAccessExpression(node)) {
      const base = unwrapExpression(node.expression);
      const prop = node.name.text;
      if (ts.isIdentifier(base) && FORBIDDEN_MEMBER_ACCESS_BASES.has(base.text)) {
        report(node, `${base.text}.${prop}`);
      } else if (
        ts.isIdentifier(base) &&
        FORBIDDEN_GLOBAL_OBJECT_BASES.has(base.text) &&
        FORBIDDEN_GLOBAL_PROPS.has(prop)
      ) {
        report(node, `${base.text}.${prop}`);
      } else if ((prop === 'window' || prop === 'document') && !ts.isIdentifier(base)) {
        report(node, `expr.${prop}`);
      } else if (prop === 'items' && !node.questionDotToken) {
        report(node, '.items');
      }
    } else if (ts.isElementAccessExpression(node)) {
      const base = unwrapExpression(node.expression);
      const key = extractStaticString(node.argumentExpression);
      if (
        ts.isIdentifier(base) &&
        FORBIDDEN_GLOBAL_OBJECT_BASES.has(base.text) &&
        key !== undefined &&
        FORBIDDEN_GLOBAL_PROPS.has(key)
      ) {
        report(node, `${base.text}[${JSON.stringify(key)}]`);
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
      const left = unwrapExpression(node.left);
      if (ts.isObjectLiteralExpression(left)) {
        checkGlobalObjectDestructure(left, node.right);
      }
    } else if (ts.isNewExpression(node)) {
      const expr = unwrapExpression(node.expression);
      if (ts.isIdentifier(expr) && expr.text === 'Image') {
        report(node, 'new Image');
      }
    } else if (ts.isIdentifier(node)) {
      if (FORBIDDEN_IDENTIFIERS.has(node.text)) {
        report(node, node.text);
      } else if (
        (node.text === 'window' || node.text === 'document') &&
        !isNonReferenceWindowOrDocument(node)
      ) {
        report(node, node.text);
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
}

if (violations > 0) {
  console.error(`\nFAIL: src/engine/ 에서 DOM 참조 ${violations}건 발견 — 엔진 우선 원칙 §3.0 위반.`);
  process.exit(1);
}
console.log('✓ 엔진 계층 DOM 참조 없음 (AST 정적 감시 통과)');
