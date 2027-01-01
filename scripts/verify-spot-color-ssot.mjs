#!/usr/bin/env node
/**
 * 공통 별색 엔진 SSOT 우회 정적 감시 게이트 (S-1..S-4).
 *
 * 비테스트 `src/**\/*.ts`를 TypeScript AST로 스캔하여:
 * - S-1: plate-identity.ts 외부의 `.normalize("NFC")` / `.normalize()` (기본 NFC) / 브래킷 우회 호출 차단
 * - S-2: dom-paint-applier.ts 외부의 `data-overprint` set/remove/toggleAttribute, set/removeAttributeNS,
 *        `dataset.overprint`, 브래킷·구조분해 우회 직접 조작 차단
 * - S-3: components/edit/noteband-dom의 저수준 오버프린트 판정 직접/별칭 호출 차단
 * - S-4: components/edit/utils의 `isZeroInkPrintColorSpec()` 직접/별칭 호출 차단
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

const S2_SINGLE_ATTR_METHODS = new Set(['setAttribute', 'removeAttribute', 'toggleAttribute']);
const S2_NS_ATTR_METHODS = new Set(['setAttributeNS', 'removeAttributeNS']);
const S2_NODE_ATTR_METHODS = new Set(['setAttributeNode', 'setAttributeNodeNS', 'setNamedItem']);
const S2_DATASET_ASSIGN_OPS = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
]);
const FN_INVOKE_METHODS = new Set(['call', 'apply', 'bind']);
const S3_LOW_LEVEL_FUNCS = new Set(['isVisibleColorOverprint', 'isTextFillOverprintActive']);
const S4_LOW_LEVEL_FUNCS = new Set(['isZeroInkPrintColorSpec']);

function unwrapExpression(expr) {
  let current = expr;
  while (
    current &&
    (ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isNonNullExpression(current))
  ) {
    current = current.expression;
  }
  return current;
}

function extractStaticString(expr, constStrings) {
  if (!expr) return undefined;
  const unwrapped = unwrapExpression(expr);
  if (ts.isStringLiteral(unwrapped) || ts.isNoSubstitutionTemplateLiteral(unwrapped)) {
    return unwrapped.text;
  }
  if (ts.isIdentifier(unwrapped) && constStrings?.has(unwrapped.text)) {
    return constStrings.get(unwrapped.text);
  }
  if (
    ts.isBinaryExpression(unwrapped) &&
    unwrapped.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    const left = extractStaticString(unwrapped.left, constStrings);
    const right = extractStaticString(unwrapped.right, constStrings);
    if (left !== undefined && right !== undefined) return left + right;
  }
  if (ts.isTemplateExpression(unwrapped)) {
    let out = unwrapped.head.text;
    for (const span of unwrapped.templateSpans) {
      const part = extractStaticString(span.expression, constStrings);
      if (part === undefined) return undefined;
      out += part + span.literal.text;
    }
    return out;
  }
  return undefined;
}

function isUndefinedExpr(expr) {
  if (!expr) return true;
  const unwrapped = unwrapExpression(expr);
  if (ts.isIdentifier(unwrapped) && unwrapped.text === 'undefined') return true;
  if (ts.isVoidExpression(unwrapped)) return true;
  return false;
}

function extractMemberName(expr, constStrings) {
  const unwrapped = unwrapExpression(expr);
  if (ts.isPropertyAccessExpression(unwrapped)) {
    return unwrapped.name.text;
  }
  if (ts.isElementAccessExpression(unwrapped)) {
    return extractStaticString(unwrapped.argumentExpression, constStrings);
  }
  return undefined;
}

function isDatasetExpression(expr, constStrings, datasetAliases) {
  const unwrapped = unwrapExpression(expr);
  if (!unwrapped) return false;
  if (ts.isIdentifier(unwrapped)) {
    return datasetAliases?.has(unwrapped.text) === true;
  }
  if (ts.isPropertyAccessExpression(unwrapped)) {
    return unwrapped.name.text === 'dataset';
  }
  if (ts.isElementAccessExpression(unwrapped)) {
    return extractStaticString(unwrapped.argumentExpression, constStrings) === 'dataset';
  }
  return false;
}

function isStringPrototypeReceiver(expr) {
  const unwrapped = unwrapExpression(expr);
  if (!unwrapped || typeof unwrapped.kind !== 'number') return false;
  if (!ts.isPropertyAccessExpression(unwrapped)) return false;
  const recv = unwrapExpression(unwrapped.expression);
  return ts.isIdentifier(recv) && recv.text === 'String' && unwrapped.name.text === 'prototype';
}

function isObjectAssignCallee(expr, constStrings) {
  const unwrapped = unwrapExpression(expr);
  if (!unwrapped) return false;
  if (ts.isPropertyAccessExpression(unwrapped)) {
    const recv = unwrapExpression(unwrapped.expression);
    return ts.isIdentifier(recv) && recv.text === 'Object' && unwrapped.name.text === 'assign';
  }
  if (ts.isElementAccessExpression(unwrapped)) {
    const recv = unwrapExpression(unwrapped.expression);
    return (
      ts.isIdentifier(recv) &&
      recv.text === 'Object' &&
      extractStaticString(unwrapped.argumentExpression, constStrings) === 'assign'
    );
  }
  return false;
}

function objectLiteralHasOverprint(expr, constStrings) {
  const unwrapped = unwrapExpression(expr);
  if (!unwrapped || !ts.isObjectLiteralExpression(unwrapped)) return false;
  for (const prop of unwrapped.properties) {
    if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) {
      const name = prop.name;
      if (ts.isIdentifier(name) && name.text === 'overprint') return true;
      if (ts.isStringLiteral(name) && name.text === 'overprint') return true;
      if (
        ts.isComputedPropertyName(name) &&
        extractStaticString(name.expression, constStrings) === 'overprint'
      ) {
        return true;
      }
    }
  }
  return false;
}

function scanFile(file, rel) {
  const source = readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

  /** File-scoped static string constants for concatenation / alias resolution. */
  const constStrings = new Map();
  /** Local identifier -> canonical imported/destructured symbol name. */
  const localAliases = new Map();
  /** Identifiers referring to an element's `dataset` object. */
  const datasetAliases = new Set();

  // Pass 1: Collect import aliases, destructured DOM attribute methods, and static const strings.
  const collectMeta = (node) => {
    if (ts.isImportDeclaration(node) && node.importClause?.namedBindings) {
      const bindings = node.importClause.namedBindings;
      if (ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) {
          const orig = el.propertyName ? el.propertyName.text : el.name.text;
          const local = el.name.text;
          if (S3_LOW_LEVEL_FUNCS.has(orig) || S4_LOW_LEVEL_FUNCS.has(orig)) {
            localAliases.set(local, orig);
          }
        }
      }
    }
    if (ts.isVariableDeclaration(node) && node.initializer) {
      if (ts.isIdentifier(node.name)) {
        const strVal = extractStaticString(node.initializer, constStrings);
        if (strVal !== undefined) {
          constStrings.set(node.name.text, strVal);
        }
        const init = unwrapExpression(node.initializer);
        if (
          init &&
          ts.isPropertyAccessExpression(init) &&
          init.name.text === 'normalize' &&
          isStringPrototypeReceiver(init.expression)
        ) {
          localAliases.set(node.name.text, 'normalize');
        }
        const memberName = extractMemberName(init, constStrings);
        if (
          memberName &&
          (S2_SINGLE_ATTR_METHODS.has(memberName) ||
            S2_NS_ATTR_METHODS.has(memberName) ||
            S3_LOW_LEVEL_FUNCS.has(memberName) ||
            S4_LOW_LEVEL_FUNCS.has(memberName) ||
            memberName === 'normalize')
        ) {
          localAliases.set(node.name.text, memberName);
        } else if (ts.isIdentifier(init) && localAliases.has(init.text)) {
          localAliases.set(node.name.text, localAliases.get(init.text));
        }
        if (isDatasetExpression(node.initializer, constStrings, datasetAliases)) {
          datasetAliases.add(node.name.text);
        }
      } else if (ts.isObjectBindingPattern(node.name)) {
        const initializerIsStringPrototype = isStringPrototypeReceiver(node.initializer);
        for (const el of node.name.elements) {
          if (!ts.isIdentifier(el.name)) continue;
          const propName = el.propertyName
            ? ts.isIdentifier(el.propertyName) || ts.isStringLiteral(el.propertyName)
              ? el.propertyName.text
              : ts.isComputedPropertyName(el.propertyName)
                ? extractStaticString(el.propertyName.expression, constStrings)
                : undefined
            : el.name.text;
          if (
            propName &&
            (S2_SINGLE_ATTR_METHODS.has(propName) ||
              S2_NS_ATTR_METHODS.has(propName) ||
              S3_LOW_LEVEL_FUNCS.has(propName) ||
              S4_LOW_LEVEL_FUNCS.has(propName))
          ) {
            localAliases.set(el.name.text, propName);
          } else if (propName === 'dataset') {
            datasetAliases.add(el.name.text);
          } else if (propName === 'normalize' && initializerIsStringPrototype) {
            localAliases.set(el.name.text, 'normalize');
          }
        }
      }
    }
    ts.forEachChild(node, collectMeta);
  };
  collectMeta(sf);

  const resolveCalledName = (expr) => {
    const unwrapped = unwrapExpression(expr);
    if (ts.isIdentifier(unwrapped)) {
      return localAliases.get(unwrapped.text) ?? unwrapped.text;
    }
    return extractMemberName(unwrapped, constStrings);
  };

  // Pass 2: Check S-1..S-4 violations.
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = unwrapExpression(node.expression);
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      const memberName = extractMemberName(callee, constStrings);
      const resolvedName = resolveCalledName(callee);
      const arg0 = node.arguments.length >= 1 ? extractStaticString(node.arguments[0], constStrings) : undefined;
      const arg1 = node.arguments.length >= 2 ? extractStaticString(node.arguments[1], constStrings) : undefined;

      // S-1: .normalize("NFC") or .normalize() (default NFC) or ['normalize'](...) or .normalize.call/apply/bind(...)
      if (
        (memberName === 'normalize' || resolvedName === 'normalize') &&
        rel !== PLATE_IDENTITY_REL &&
        (arg0 === 'NFC' || node.arguments.length === 0 || isUndefinedExpr(node.arguments[0]))
      ) {
        violations.push(`S-1 ${rel}:${line} — plate-identity.ts 외부 .normalize("NFC"/기본값) 호출`);
      }
      if (
        FN_INVOKE_METHODS.has(memberName) &&
        rel !== PLATE_IDENTITY_REL &&
        (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee))
      ) {
        const recv = unwrapExpression(callee.expression);
        const recvName = extractMemberName(recv, constStrings) ??
          (ts.isIdentifier(recv) ? localAliases.get(recv.text) : undefined);
        if (recvName === 'normalize') {
          const isApply = memberName === 'apply';
          const modeArg = isApply
            ? (node.arguments.length >= 2 && ts.isArrayLiteralExpression(unwrapExpression(node.arguments[1]))
              ? unwrapExpression(node.arguments[1]).elements[0]
              : undefined)
            : node.arguments[1];
          const modeStr = modeArg !== undefined ? extractStaticString(modeArg, constStrings) : undefined;
          if (modeStr === 'NFC' || modeArg === undefined || isUndefinedExpr(modeArg)) {
            violations.push(`S-1 ${rel}:${line} — plate-identity.ts 외부 normalize.${memberName}("NFC"/기본값) 호출`);
          }
        }
      }

      // S-1: Reflect.apply(s.normalize, ...) / Reflect.apply(String.prototype.normalize, ...)
      if (
        rel !== PLATE_IDENTITY_REL &&
        memberName === 'apply' &&
        (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee))
      ) {
        const recv = unwrapExpression(callee.expression);
        if (ts.isIdentifier(recv) && recv.text === 'Reflect' && node.arguments.length >= 1) {
          const target = unwrapExpression(node.arguments[0]);
          if (extractMemberName(target, constStrings) === 'normalize') {
            const argsArray = node.arguments.length >= 3
              ? unwrapExpression(node.arguments[2])
              : undefined;
            const modeArg = argsArray && ts.isArrayLiteralExpression(argsArray)
              ? argsArray.elements[0]
              : undefined;
            const modeStr = modeArg !== undefined ? extractStaticString(modeArg, constStrings) : undefined;
            if (modeStr === 'NFC' || modeArg === undefined || isUndefinedExpr(modeArg)) {
              violations.push(`S-1 ${rel}:${line} — plate-identity.ts 외부 Reflect.apply(normalize, ...) 호출`);
            }
          }
        }
      }

      // S-2: setAttribute/removeAttribute/toggleAttribute("data-overprint") or NS / Node variants (case-insensitive)
      if (isS2Scope(rel)) {
        if (S2_SINGLE_ATTR_METHODS.has(resolvedName) && typeof arg0 === 'string' && arg0.toLowerCase() === 'data-overprint') {
          violations.push(`S-2 ${rel}:${line} — dom-paint-applier.ts 외부 ${resolvedName}("data-overprint") 직접 호출`);
        }
        if (S2_NS_ATTR_METHODS.has(resolvedName) && typeof arg1 === 'string' && arg1.toLowerCase() === 'data-overprint') {
          violations.push(`S-2 ${rel}:${line} — dom-paint-applier.ts 외부 ${resolvedName}(..., "data-overprint") 직접 호출`);
        }
        if (S2_NODE_ATTR_METHODS.has(resolvedName)) {
          violations.push(`S-2 ${rel}:${line} — dom-paint-applier.ts 외부 ${resolvedName}() 직접 호출`);
        }
        if (
          isObjectAssignCallee(node.expression, constStrings) &&
          node.arguments.length >= 2 &&
          isDatasetExpression(node.arguments[0], constStrings, datasetAliases) &&
          objectLiteralHasOverprint(node.arguments[1], constStrings)
        ) {
          violations.push(`S-2 ${rel}:${line} — dom-paint-applier.ts 외부 Object.assign(dataset, { overprint }) 직접 호출`);
        }
      }

      // S-3: low-level overprint predicate direct/aliased call
      if (isS3Scope(rel) && S3_LOW_LEVEL_FUNCS.has(resolvedName)) {
        violations.push(`S-3 ${rel}:${line} — 저수준 오버프린트 판정 ${resolvedName}() 직접 호출`);
      }

      // S-4: low-level zero-ink predicate direct/aliased call
      if (isS4Scope(rel) && S4_LOW_LEVEL_FUNCS.has(resolvedName)) {
        violations.push(`S-4 ${rel}:${line} — 저수준 0-ink 판정 isZeroInkPrintColorSpec() 직접 호출`);
      }
    }

    // S-2: el.dataset.overprint = ... / el.dataset['overprint'] = ... / delete el.dataset.overprint
    if (isS2Scope(rel)) {
      if (
        ts.isBinaryExpression(node) &&
        S2_DATASET_ASSIGN_OPS.has(node.operatorToken.kind)
      ) {
        const lhs = unwrapExpression(node.left);
        if (
          (ts.isPropertyAccessExpression(lhs) || ts.isElementAccessExpression(lhs)) &&
          extractMemberName(lhs, constStrings) === 'overprint' &&
          isDatasetExpression(lhs.expression, constStrings, datasetAliases)
        ) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          violations.push(`S-2 ${rel}:${line} — dom-paint-applier.ts 외부 dataset.overprint 직접 대입`);
        }
      }
      if (ts.isDeleteExpression(node)) {
        const target = unwrapExpression(node.expression);
        if (
          (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) &&
          extractMemberName(target, constStrings) === 'overprint' &&
          isDatasetExpression(target.expression, constStrings, datasetAliases)
        ) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          violations.push(`S-2 ${rel}:${line} — dom-paint-applier.ts 외부 dataset.overprint 직접 삭제`);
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
console.log('✓ 공통 별색 엔진 SSOT 우회 없음 (0 violations, S-1..S-4)');
