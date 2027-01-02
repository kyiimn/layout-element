#!/usr/bin/env node
/**
 * 공통 별색 엔진 SSOT 우회 정적 감시 게이트 (S-1..S-8, S-10).
 *
 * 비테스트 `src/**\/*.ts`를 TypeScript AST로 스캔하여:
 * - S-1: plate-identity.ts 외부의 `.normalize("NFC")` / `.normalize()` (기본 NFC) / 브래킷 우회 호출 차단
 * - S-2: dom-paint-applier.ts 외부의 `data-overprint` set/remove/toggleAttribute, set/removeAttributeNS,
 *        `dataset.overprint`, 브래킷·구조분해 우회 직접 조작 차단
 * - S-3: components/edit/noteband-dom의 저수준 오버프린트 판정 직접/별칭 호출 차단
 * - S-4: components/edit/utils의 `isZeroInkPrintColorSpec()` 직접/별칭 호출 차단
 *
 * 공통 로더·수집·언래핑·정적 문자열 폴딩은 `scripts/lib/ast-helpers.mjs`를 공유한다.
 * lexically scopeStack 기반으로 상수·별칭을 해석해 내부 스코프 섀도잉 우회를 차단하고,
 * `Object.defineProperties`/`removeNamedItem`/`removeNamedItemNS`, unknown spread + 후행 인자,
 * 삼항 `.call` 언래핑을 추가 감지한다.
 *
 * 실행:
 *   node scripts/verify-spot-color-ssot.mjs          # 기본: src/ 스캔
 *   node scripts/verify-spot-color-ssot.mjs <root>   # 지정 루트 스캔 (테스트 전용)
 *
 * @file scripts/verify-spot-color-ssot.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ts,
  collectTs,
  unwrapExpression,
  createStaticStringFolder,
  collectBindingNames as collectBindingNamesInto,
  isScopeNode as isSpotScopeNode,
  populateScopeBindings as populateSpotScopeBindings,
} from './lib/ast-helpers.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(process.argv[2] ?? join(__dirname, '..', 'src'));
const PLATE_IDENTITY_REL = 'engine/spot-color/plate-identity.ts';
const DOM_PAINT_APPLIER_REL = 'utils/dom-paint-applier.ts';

function isTestFile(rel) {
  return /\.(test|spec)\.[cm]?tsx?$/.test(rel) || rel.includes('/__tests__/') || rel.startsWith('__tests__/');
}

function isS2Scope(rel) {
  if (rel === DOM_PAINT_APPLIER_REL) return false;
  return rel.startsWith('components/') || rel.startsWith('edit/') || rel.startsWith('utils/') || rel.startsWith('react/');
}

function isS3Scope(rel) {
  return (
    rel.startsWith('components/') ||
    rel.startsWith('edit/') ||
    rel.startsWith('react/') ||
    (rel.startsWith('utils/') && rel !== 'utils/css-color.ts')
  );
}

function isS4Scope(rel) {
  return rel.startsWith('components/') || rel.startsWith('edit/') || rel.startsWith('utils/') || rel.startsWith('react/');
}

const violations = [];

const S2_SINGLE_ATTR_METHODS = new Set(['setAttribute', 'removeAttribute', 'toggleAttribute']);
const S2_NS_ATTR_METHODS = new Set(['setAttributeNS', 'removeAttributeNS']);
const S2_NODE_ATTR_METHODS = new Set([
  'setAttributeNode',
  'setAttributeNodeNS',
  'setNamedItem',
  'removeNamedItem',
  'removeNamedItemNS',
]);
const S2_DATASET_ASSIGN_OPS = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
]);
const FN_INVOKE_METHODS = new Set(['call', 'apply', 'bind']);
const S3_LOW_LEVEL_FUNCS = new Set(['isVisibleColorOverprint', 'isTextFillOverprintActive']);
const S4_LOW_LEVEL_FUNCS = new Set(['isZeroInkPrintColorSpec']);
// S-5: ColorRegistry.getInstance()는 host-context.ts 및 color-registry.ts (+ 런타임 프로브)에만 허용
const S5_ALLOWLIST = new Set([
  'utils/host-context.ts',
  'resource/color-registry.ts',
  'components/layout/p72-runtime-contract-probe.ts',
]);
// S-6: FORBIDDEN_*_KEYS.has() 직접 호출은 정본 판정 모듈과 내부 스와치 키 순회(Section 8 오탐 판정)에만 허용
const S6_ALLOWLIST = new Set([
  'engine/spot-color/plate-identity.ts',
  'engine/color-resolver.ts',
]);
// S-7: Math.ceil(expr * ppm) 직접 호출은 safe-record.ts(computePositivePxFromMm)에만 허용
const S7_ALLOWLIST = new Set(['engine/spot-color/safe-record.ts']);
// S-8: inlineStyleEqual 선언은 paragraph-text-utils.ts 정본에만 허용
const S8_ALLOWLIST = new Set(['engine/paragraph-text-utils.ts']);
// S-10: src/engine/spot-color/ 내 원시 Array.isArray는 safe-record.ts에만 허용
const S10_ALLOWLIST = new Set(['engine/spot-color/safe-record.ts']);

const isPpmExpression = (expr) => {
  const u = unwrapExpression(expr);
  if (!u) return false;
  if (ts.isIdentifier(u)) return u.text === 'ppm' || u.text.endsWith('Ppm');
  if (ts.isPropertyAccessExpression(u)) return u.name.text === 'ppm' || u.name.text.endsWith('Ppm');
  return false;
};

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
    constArrays: new Map(),
    constObjectLiterals: new Map(),
    datasetAliases: new Set(),
    arrayAliases: new Set(),
  });

  /** scopeStack을 상단→하단으로 조회하되, 중간에 `bindings` 섀도잉이 있으면 undefined. */
  const lookupMap = (field, name) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      const scope = scopeStack[i];
      if (scope[field].has(name)) return scope[field].get(name);
      if (scope.bindings.has(name)) return undefined;
    }
    return undefined;
  };
  const resolveAlias = (name) => lookupMap('localAliases', name);
  const resolveConstArray = (name) => lookupMap('constArrays', name);
  const resolveConstObject = (name) => lookupMap('constObjectLiterals', name);
  const hasDatasetAlias = (name) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      const scope = scopeStack[i];
      if (scope.datasetAliases.has(name)) return true;
      if (scope.bindings.has(name)) return false;
    }
    return false;
  };
  const hasArrayAlias = (name) => {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      const scope = scopeStack[i];
      if (scope.arrayAliases.has(name)) return true;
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
  const GLOBAL_HOSTS = new Set(['globalThis', 'window', 'self']);
  const isArrayCtorExpr = (expr, depth = 0) => {
    if (!expr || depth > 8) return false;
    const u = unwrapExpression(expr);
    if (!u) return false;
    if (ts.isIdentifier(u)) {
      if (u.text === 'Array') return isUnshadowedGlobal('Array');
      return hasArrayAlias(u.text);
    }
    if (ts.isPropertyAccessExpression(u) || ts.isElementAccessExpression(u)) {
      const recv = unwrapExpression(u.expression);
      const member = extractMemberName(u);
      return (
        member === 'Array' &&
        ts.isIdentifier(recv) &&
        GLOBAL_HOSTS.has(recv.text) &&
        isUnshadowedGlobal(recv.text)
      );
    }
    return false;
  };
  const isArrayIsArrayRef = (expr, depth = 0) => {
    if (!expr || depth > 8) return false;
    const u = unwrapExpression(expr);
    if (!u) return false;
    if (ts.isConditionalExpression(u)) {
      return isArrayIsArrayRef(u.whenTrue, depth + 1) || isArrayIsArrayRef(u.whenFalse, depth + 1);
    }
    if (
      ts.isBinaryExpression(u) &&
      (u.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        u.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    ) {
      return isArrayIsArrayRef(u.left, depth + 1) || isArrayIsArrayRef(u.right, depth + 1);
    }
    if (ts.isIdentifier(u)) {
      return resolveAlias(u.text) === 'Array.isArray';
    }
    if (ts.isPropertyAccessExpression(u) || ts.isElementAccessExpression(u)) {
      return extractMemberName(u) === 'isArray' && isArrayCtorExpr(u.expression, depth + 1);
    }
    return false;
  };

  const fold = createStaticStringFolder(scopeStack);

  const foldNumberInline = (expr, depth = 0) => {
    if (!expr || depth > 8) return undefined;
    const u = unwrapExpression(expr);
    if (ts.isNumericLiteral(u)) return Number(u.text);
    if (ts.isPrefixUnaryExpression(u)) {
      const operand = foldNumberInline(u.operand, depth + 1);
      if (operand === undefined) return undefined;
      if (u.operator === ts.SyntaxKind.MinusToken) return -operand;
      if (u.operator === ts.SyntaxKind.PlusToken) return operand;
      return undefined;
    }
    if (ts.isIdentifier(u)) return lookupMap('numericConsts', u.text);
    return undefined;
  };

  function extractStaticString(expr, depth = 0) {
    if (!expr || depth > 16) return undefined;
    const value = fold(expr, depth);
    if (value !== undefined) return value;
    // S-1 전용: String.raw`` 태그드 템플릿 폴딩 (String이 섀도잉되지 않은 경우만)
    const unwrapped = unwrapExpression(expr);
    if (ts.isTaggedTemplateExpression(unwrapped)) {
      const tag = unwrapExpression(unwrapped.tag);
      if (
        ts.isPropertyAccessExpression(tag) &&
        tag.name.text === 'raw' &&
        isUnshadowedGlobal('String') &&
        ts.isIdentifier(unwrapExpression(tag.expression)) &&
        unwrapExpression(tag.expression).text === 'String'
      ) {
        const tpl = unwrapped.template;
        if (ts.isNoSubstitutionTemplateLiteral(tpl)) {
          return tpl.rawText ?? tpl.text;
        }
        if (ts.isTemplateExpression(tpl)) {
          let out = tpl.head.rawText ?? tpl.head.text;
          for (const span of tpl.templateSpans) {
            const part = extractStaticString(span.expression, depth + 1);
            if (part === undefined) return undefined;
            out += part + (span.literal.rawText ?? span.literal.text);
          }
          return out;
        }
      }
    }
    return undefined;
  }

  function extractStaticStringCandidates(expr, depth = 0) {
    if (!expr || depth > 16) return [];
    const u = unwrapExpression(expr);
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
    const value = extractStaticString(expr, depth + 1);
    return value !== undefined ? [value] : [];
  }

  function flattenStaticCallArguments(argNodes, depth = 0, visiting = new Set()) {
    const args = [];
    let hasUnknownSpread = false;
    if (!argNodes || depth > 16) return { args, hasUnknownSpread: true };
    for (const arg of argNodes) {
      const u = unwrapExpression(arg);
      if (ts.isSpreadElement(u)) {
        const inner = unwrapExpression(u.expression);
        let resolvedArray;
        if (ts.isArrayLiteralExpression(inner)) {
          resolvedArray = inner;
        } else if (ts.isIdentifier(inner) && !visiting.has(inner.text)) {
          const bound = resolveConstArray(inner.text);
          if (bound) {
            visiting.add(inner.text);
            resolvedArray = bound;
          }
        }
        if (resolvedArray) {
          const nested = flattenStaticCallArguments(resolvedArray.elements, depth + 1, visiting);
          args.push(...nested.args);
          if (nested.hasUnknownSpread) hasUnknownSpread = true;
          if (ts.isIdentifier(inner)) visiting.delete(inner.text);
        } else {
          hasUnknownSpread = true;
        }
        continue;
      }
      args.push(u);
    }
    return { args, hasUnknownSpread };
  }

  function resolveApplyArgArray(argExpr) {
    if (!argExpr) return { args: [], hasUnknownSpread: false };
    const u = unwrapExpression(argExpr);
    let arrayExpr;
    if (ts.isArrayLiteralExpression(u)) {
      arrayExpr = u;
    } else if (ts.isIdentifier(u)) {
      const bound = resolveConstArray(u.text);
      if (bound) arrayExpr = bound;
    }
    if (!arrayExpr) return { args: [], hasUnknownSpread: true };
    return flattenStaticCallArguments(arrayExpr.elements);
  }

  function isUndefinedExpr(expr) {
    if (!expr) return true;
    const unwrapped = unwrapExpression(expr);
    if (ts.isIdentifier(unwrapped) && unwrapped.text === 'undefined') return true;
    if (ts.isVoidExpression(unwrapped)) return true;
    return false;
  }

  function isNfcModeExpression(expr) {
    if (!expr) return true;
    if (isUndefinedExpr(expr)) return true;
    return extractStaticStringCandidates(expr).includes('NFC');
  }

  function isNfcModeCallArguments(argNodes) {
    const flat = flattenStaticCallArguments(argNodes);
    if (flat.args.length === 0) return !flat.hasUnknownSpread;
    return isNfcModeExpression(flat.args[0]);
  }

  function extractMemberName(expr) {
    const unwrapped = unwrapExpression(expr);
    if (ts.isPropertyAccessExpression(unwrapped)) {
      return unwrapped.name.text;
    }
    if (ts.isElementAccessExpression(unwrapped)) {
      return extractStaticString(unwrapped.argumentExpression);
    }
    return undefined;
  }

  function isDatasetExpression(expr) {
    const unwrapped = unwrapExpression(expr);
    if (!unwrapped) return false;
    if (ts.isIdentifier(unwrapped)) {
      return hasDatasetAlias(unwrapped.text);
    }
    if (ts.isPropertyAccessExpression(unwrapped)) {
      return unwrapped.name.text === 'dataset';
    }
    if (ts.isElementAccessExpression(unwrapped)) {
      return extractStaticString(unwrapped.argumentExpression) === 'dataset';
    }
    return false;
  }

  function isStringPrototypeReceiver(expr) {
    const unwrapped = unwrapExpression(expr);
    if (!unwrapped || typeof unwrapped.kind !== 'number') return false;
    if (!ts.isPropertyAccessExpression(unwrapped)) return false;
    const recv = unwrapExpression(unwrapped.expression);
    return (
      ts.isIdentifier(recv) &&
      recv.text === 'String' &&
      unwrapped.name.text === 'prototype' &&
      isUnshadowedGlobal('String')
    );
  }

  function isObjectAssignCallee(expr) {
    const unwrapped = unwrapExpression(expr);
    if (!unwrapped) return false;
    if (!isUnshadowedGlobal('Object')) return false;
    if (ts.isPropertyAccessExpression(unwrapped)) {
      const recv = unwrapExpression(unwrapped.expression);
      return ts.isIdentifier(recv) && recv.text === 'Object' && unwrapped.name.text === 'assign';
    }
    if (ts.isElementAccessExpression(unwrapped)) {
      const recv = unwrapExpression(unwrapped.expression);
      return (
        ts.isIdentifier(recv) &&
        recv.text === 'Object' &&
        extractStaticString(unwrapped.argumentExpression) === 'assign'
      );
    }
    return false;
  }

  function matchBuiltinMethodCallee(callee, builtinName, methods) {
    const c = unwrapExpression(callee);
    if (!c) return undefined;
    if (!isUnshadowedGlobal(builtinName)) return undefined;
    if (ts.isPropertyAccessExpression(c)) {
      const recv = unwrapExpression(c.expression);
      if (ts.isIdentifier(recv) && recv.text === builtinName && methods.has(c.name.text)) {
        return c.name.text;
      }
      return undefined;
    }
    if (ts.isElementAccessExpression(c)) {
      const recv = unwrapExpression(c.expression);
      const method = extractStaticString(c.argumentExpression);
      if (
        ts.isIdentifier(recv) &&
        recv.text === builtinName &&
        method !== undefined &&
        methods.has(method)
      ) {
        return method;
      }
    }
    return undefined;
  }

  function objectLiteralHasOverprint(expr, visited = new Set(), depth = 0) {
    if (!expr || depth > 16) return false;
    const unwrapped = unwrapExpression(expr);
    if (!unwrapped) return false;
    if (ts.isIdentifier(unwrapped)) {
      if (visited.has(unwrapped.text)) return false;
      const bound = resolveConstObject(unwrapped.text);
      if (!bound) return false;
      visited.add(unwrapped.text);
      return objectLiteralHasOverprint(bound, visited, depth + 1);
    }
    if (ts.isConditionalExpression(unwrapped)) {
      return (
        objectLiteralHasOverprint(unwrapped.whenTrue, new Set(visited), depth + 1) ||
        objectLiteralHasOverprint(unwrapped.whenFalse, new Set(visited), depth + 1)
      );
    }
    if (!ts.isObjectLiteralExpression(unwrapped)) return false;
    for (const prop of unwrapped.properties) {
      if (ts.isSpreadAssignment(prop)) {
        if (objectLiteralHasOverprint(prop.expression, new Set(visited), depth + 1)) {
          return true;
        }
        continue;
      }
      if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) {
        const name = prop.name;
        if (ts.isIdentifier(name) && name.text === 'overprint') return true;
        if (ts.isStringLiteral(name) && name.text === 'overprint') return true;
        if (
          ts.isComputedPropertyName(name) &&
          extractStaticStringCandidates(name.expression).includes('overprint')
        ) {
          return true;
        }
      }
    }
    return false;
  }

  function collectCalledTargetNames(expr) {
    const u = unwrapExpression(expr);
    if (!u) return [];
    if (ts.isConditionalExpression(u)) {
      return [
        ...collectCalledTargetNames(u.whenTrue),
        ...collectCalledTargetNames(u.whenFalse),
      ];
    }
    if (
      ts.isBinaryExpression(u) &&
      (u.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        u.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    ) {
      return [...collectCalledTargetNames(u.left), ...collectCalledTargetNames(u.right)];
    }
    if (ts.isPropertyAccessExpression(u) || ts.isElementAccessExpression(u)) {
      const name = extractMemberName(u);
      return name ? [name] : [];
    }
    if (ts.isIdentifier(u)) {
      return [resolveAlias(u.text) ?? u.text];
    }
    return [];
  }

  // ---- Pass 1: scope-aware 메타 수집 (상수·배열·객체·별칭·dataset) ----
  const collectMeta = (node) => {
    if (isSpotScopeNode(node)) {
      const scope = makeScope(new Set());
      populateSpotScopeBindings(node, scope.bindings);
      scopeByNode.set(node, scope);
      scopeStack.push(scope);
    }

    const topScope = scopeStack[scopeStack.length - 1];

    if (ts.isImportDeclaration(node) && node.importClause?.namedBindings) {
      const bindings = node.importClause.namedBindings;
      if (ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) {
          const orig = el.propertyName ? el.propertyName.text : el.name.text;
          const local = el.name.text;
          if (S3_LOW_LEVEL_FUNCS.has(orig) || S4_LOW_LEVEL_FUNCS.has(orig)) {
            topScope.localAliases.set(local, orig);
          } else if (orig === 'ColorRegistry') {
            topScope.localAliases.set(local, 'ColorRegistry');
          }
        }
      }
    }

    if (ts.isVariableDeclaration(node) && node.initializer) {
      if (ts.isIdentifier(node.name)) {
        const name = node.name.text;
        const strVal = extractStaticString(node.initializer);
        if (strVal !== undefined) topScope.stringConsts.set(name, strVal);

        const init = unwrapExpression(node.initializer);
        if (ts.isArrayLiteralExpression(init)) {
          topScope.constArrays.set(name, init);
          const arr = [];
          let allStrings = true;
          for (const el of init.elements) {
            if (ts.isSpreadElement(el)) {
              allStrings = false;
              break;
            }
            const s = extractStaticString(el);
            if (s === undefined) {
              allStrings = false;
              break;
            }
            arr.push(s);
          }
          if (allStrings) topScope.stringArrayConsts.set(name, arr);
        } else if (ts.isIdentifier(init) && resolveConstArray(init.text)) {
          topScope.constArrays.set(name, resolveConstArray(init.text));
        }

        if (ts.isObjectLiteralExpression(init)) {
          topScope.constObjectLiterals.set(name, init);
        } else if (ts.isIdentifier(init) && resolveConstObject(init.text)) {
          topScope.constObjectLiterals.set(name, resolveConstObject(init.text));
        }

        const numVal = foldNumberInline(node.initializer);
        if (numVal !== undefined) topScope.numericConsts.set(name, numVal);

        if (
          init &&
          ts.isPropertyAccessExpression(init) &&
          init.name.text === 'normalize' &&
          isStringPrototypeReceiver(init.expression)
        ) {
          topScope.localAliases.set(name, 'normalize');
        }
        const memberName = extractMemberName(init);
        const initRecv =
          init && (ts.isPropertyAccessExpression(init) || ts.isElementAccessExpression(init))
            ? unwrapExpression(init.expression)
            : undefined;
        const initRecvName = initRecv && ts.isIdentifier(initRecv) ? initRecv.text : undefined;
        const initRecvResolved = initRecvName
          ? (resolveAlias(initRecvName) ?? initRecvName)
          : undefined;
        if (isArrayCtorExpr(init)) {
          topScope.arrayAliases.add(name);
        } else if (initRecvResolved === 'ColorRegistry' && memberName === 'getInstance') {
          topScope.localAliases.set(name, 'ColorRegistry.getInstance');
        } else if (initRecvName === 'Math' && isUnshadowedGlobal('Math') && memberName === 'ceil') {
          topScope.localAliases.set(name, 'Math.ceil');
        } else if (isArrayIsArrayRef(init)) {
          topScope.localAliases.set(name, 'Array.isArray');
        } else if (
          memberName &&
          (S2_SINGLE_ATTR_METHODS.has(memberName) ||
            S2_NS_ATTR_METHODS.has(memberName) ||
            S3_LOW_LEVEL_FUNCS.has(memberName) ||
            S4_LOW_LEVEL_FUNCS.has(memberName) ||
            memberName === 'normalize')
        ) {
          topScope.localAliases.set(name, memberName);
        } else if (ts.isIdentifier(init) && resolveAlias(init.text)) {
          topScope.localAliases.set(name, resolveAlias(init.text));
        }
        if (isDatasetExpression(node.initializer)) {
          topScope.datasetAliases.add(name);
        }
      } else if (ts.isObjectBindingPattern(node.name)) {
        const initializerIsStringPrototype = isStringPrototypeReceiver(node.initializer);
        const initUnwrapped = unwrapExpression(node.initializer);
        const initIdentName =
          initUnwrapped && ts.isIdentifier(initUnwrapped) ? initUnwrapped.text : undefined;
        const initIsForbiddenKeys =
          typeof initIdentName === 'string' && /^FORBIDDEN_.*_KEYS$/.test(initIdentName);
        const initIsMath = initIdentName === 'Math' && isUnshadowedGlobal('Math');
        const initIsArray = isArrayCtorExpr(initUnwrapped);
        const initIsColorRegistry =
          initIdentName !== undefined &&
          (resolveAlias(initIdentName) ?? initIdentName) === 'ColorRegistry';
        for (const el of node.name.elements) {
          if (!ts.isIdentifier(el.name)) continue;
          const propName = el.propertyName
            ? ts.isIdentifier(el.propertyName) || ts.isStringLiteral(el.propertyName)
              ? el.propertyName.text
              : ts.isComputedPropertyName(el.propertyName)
                ? extractStaticString(el.propertyName.expression)
                : undefined
            : el.name.text;
          if (propName === 'has' && initIsForbiddenKeys) {
            topScope.localAliases.set(el.name.text, 'FORBIDDEN_KEYS.has');
          } else if (propName === 'ceil' && initIsMath) {
            topScope.localAliases.set(el.name.text, 'Math.ceil');
          } else if (propName === 'isArray' && initIsArray) {
            topScope.localAliases.set(el.name.text, 'Array.isArray');
          } else if (propName === 'getInstance' && initIsColorRegistry) {
            topScope.localAliases.set(el.name.text, 'ColorRegistry.getInstance');
          } else if (
            propName &&
            (S2_SINGLE_ATTR_METHODS.has(propName) ||
              S2_NS_ATTR_METHODS.has(propName) ||
              S3_LOW_LEVEL_FUNCS.has(propName) ||
              S4_LOW_LEVEL_FUNCS.has(propName))
          ) {
            topScope.localAliases.set(el.name.text, propName);
          } else if (propName === 'dataset') {
            topScope.datasetAliases.add(el.name.text);
          } else if (propName === 'normalize' && initializerIsStringPrototype) {
            topScope.localAliases.set(el.name.text, 'normalize');
          }
        }
      }
    }

    ts.forEachChild(node, collectMeta);
    if (isSpotScopeNode(node)) scopeStack.pop();
  };
  collectMeta(sf);

  const resolveCalledName = (expr) => {
    const unwrapped = unwrapExpression(expr);
    if (ts.isIdentifier(unwrapped)) {
      return resolveAlias(unwrapped.text) ?? unwrapped.text;
    }
    return extractMemberName(unwrapped);
  };

  // ---- Pass 2: S-1..S-4 위반 검사 ----
  const visit = (node) => {
    if (isSpotScopeNode(node)) {
      scopeStack.push(scopeByNode.get(node));
    }

    if (ts.isCallExpression(node)) {
      const callee = unwrapExpression(node.expression);
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      const memberName = extractMemberName(callee);
      const resolvedName = resolveCalledName(callee);
      const flatArgs = flattenStaticCallArguments(node.arguments);
      const flatArg0Candidates = flatArgs.args[0]
        ? extractStaticStringCandidates(flatArgs.args[0])
        : [];
      const flatArg1Candidates = flatArgs.args[1]
        ? extractStaticStringCandidates(flatArgs.args[1])
        : [];

      // .call/.apply/.bind 및 Reflect.apply 호출을 대상 함수명 + 실효 인자로 언래핑한다.
      let wrappedTargetCandidates = [];
      let wrappedArgs;
      if (
        (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) &&
        FN_INVOKE_METHODS.has(memberName)
      ) {
        const recv = unwrapExpression(callee.expression);
        wrappedTargetCandidates = collectCalledTargetNames(recv);
        if (wrappedTargetCandidates.length > 0) {
          wrappedArgs =
            memberName === 'apply'
              ? resolveApplyArgArray(node.arguments[1])
              : flattenStaticCallArguments(node.arguments.slice(1));
        }
      }
      if (node.arguments.length >= 1) {
        const reflectApplyName = matchBuiltinMethodCallee(
          node.expression,
          'Reflect',
          new Set(['apply']),
        );
        if (reflectApplyName) {
          const targetExpr = unwrapExpression(node.arguments[0]);
          const targetCandidates = collectCalledTargetNames(targetExpr);
          if (targetCandidates.length > 0) {
            wrappedTargetCandidates = targetCandidates;
            wrappedArgs =
              node.arguments.length >= 3
                ? resolveApplyArgArray(node.arguments[2])
                : { args: [], hasUnknownSpread: false };
          }
        }
      }

      // S-1: .normalize("NFC") or .normalize() (default NFC) or ['normalize'](...) or .normalize.call/apply/bind(...)
      if (
        (memberName === 'normalize' || resolvedName === 'normalize') &&
        rel !== PLATE_IDENTITY_REL &&
        isNfcModeCallArguments(node.arguments)
      ) {
        violations.push(`S-1 ${rel}:${line} — plate-identity.ts 외부 .normalize("NFC"/기본값) 호출`);
      }
      if (
        FN_INVOKE_METHODS.has(memberName) &&
        rel !== PLATE_IDENTITY_REL &&
        (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee))
      ) {
        const recv = unwrapExpression(callee.expression);
        const recvName =
          extractMemberName(recv) ??
          (ts.isIdentifier(recv) ? resolveAlias(recv.text) : undefined);
        if (recvName === 'normalize') {
          let isDefaultNfc;
          if (memberName === 'apply') {
            if (node.arguments.length < 2) {
              isDefaultNfc = true;
            } else {
              const appliedArgs = resolveApplyArgArray(node.arguments[1]);
              isDefaultNfc =
                appliedArgs.hasUnknownSpread || appliedArgs.args.length === 0
                  ? true
                  : isNfcModeExpression(appliedArgs.args[0]);
            }
          } else {
            const rest = flattenStaticCallArguments(node.arguments.slice(1));
            isDefaultNfc =
              rest.args.length === 0
                ? !rest.hasUnknownSpread
                : isNfcModeExpression(rest.args[0]);
          }
          if (isDefaultNfc) {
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
        if (ts.isIdentifier(recv) && recv.text === 'Reflect' && isUnshadowedGlobal('Reflect') && node.arguments.length >= 1) {
          const target = unwrapExpression(node.arguments[0]);
          const targetNames = collectCalledTargetNames(target);
          if (targetNames.includes('normalize')) {
            const appliedArgs = node.arguments.length >= 3
              ? resolveApplyArgArray(node.arguments[2])
              : { args: [], hasUnknownSpread: false };
            const isDefaultNfc =
              appliedArgs.args.length === 0
                ? true
                : isNfcModeExpression(appliedArgs.args[0]);
            if (isDefaultNfc) {
              violations.push(`S-1 ${rel}:${line} — plate-identity.ts 외부 Reflect.apply(normalize, ...) 호출`);
            }
          }
        }
      }

      // S-2: setAttribute/removeAttribute/toggleAttribute("data-overprint") or NS / Node variants (case-insensitive)
      if (isS2Scope(rel)) {
        if (S2_SINGLE_ATTR_METHODS.has(resolvedName)) {
          if (flatArg0Candidates.some((value) => value.toLowerCase() === 'data-overprint')) {
            violations.push(`S-2 ${rel}:${line} — dom-paint-applier.ts 외부 ${resolvedName}("data-overprint") 직접 호출`);
          } else if (flatArgs.hasUnknownSpread) {
            violations.push(`S-2 ${rel}:${line} — dom-paint-applier.ts 외부 ${resolvedName}(...spread) 호출`);
          }
        }
        if (S2_NS_ATTR_METHODS.has(resolvedName)) {
          if (flatArg1Candidates.some((value) => value.toLowerCase() === 'data-overprint')) {
            violations.push(`S-2 ${rel}:${line} — dom-paint-applier.ts 외부 ${resolvedName}(..., "data-overprint") 직접 호출`);
          } else if (flatArgs.hasUnknownSpread) {
            violations.push(`S-2 ${rel}:${line} — dom-paint-applier.ts 외부 ${resolvedName}(...spread) 호출`);
          }
        }
        if (S2_NODE_ATTR_METHODS.has(resolvedName)) {
          violations.push(`S-2 ${rel}:${line} — dom-paint-applier.ts 외부 ${resolvedName}() 직접 호출`);
        }
        if (wrappedArgs) {
          const singleTarget = wrappedTargetCandidates.find((c) => S2_SINGLE_ATTR_METHODS.has(c));
          if (singleTarget) {
            const candidates = wrappedArgs.args[0]
              ? extractStaticStringCandidates(wrappedArgs.args[0])
              : [];
            if (candidates.some((value) => value.toLowerCase() === 'data-overprint')) {
              violations.push(`S-2 ${rel}:${line} — dom-paint-applier.ts 외부 ${singleTarget}(...) 우회 호출`);
            } else if (wrappedArgs.hasUnknownSpread) {
              violations.push(`S-2 ${rel}:${line} — dom-paint-applier.ts 외부 ${singleTarget}(...spread) 우회 호출`);
            }
          }
          const nsTarget = wrappedTargetCandidates.find((c) => S2_NS_ATTR_METHODS.has(c));
          if (nsTarget) {
            const candidates = wrappedArgs.args[1]
              ? extractStaticStringCandidates(wrappedArgs.args[1])
              : [];
            if (candidates.some((value) => value.toLowerCase() === 'data-overprint')) {
              violations.push(`S-2 ${rel}:${line} — dom-paint-applier.ts 외부 ${nsTarget}(..., "data-overprint") 우회 호출`);
            } else if (wrappedArgs.hasUnknownSpread) {
              violations.push(`S-2 ${rel}:${line} — dom-paint-applier.ts 외부 ${nsTarget}(...spread) 우회 호출`);
            }
          }
        }
        if (
          isObjectAssignCallee(node.expression) &&
          node.arguments.length >= 2 &&
          isDatasetExpression(node.arguments[0])
        ) {
          const hasOverprintSource = node.arguments.slice(1).some((arg) => {
            const u = unwrapExpression(arg);
            if (ts.isSpreadElement(u)) {
              const inner = unwrapExpression(u.expression);
              if (ts.isArrayLiteralExpression(inner)) {
                return inner.elements.some(
                  (el) => !ts.isSpreadElement(el) && objectLiteralHasOverprint(el),
                );
              }
              return false;
            }
            return objectLiteralHasOverprint(u);
          });
          if (hasOverprintSource) {
            violations.push(`S-2 ${rel}:${line} — dom-paint-applier.ts 외부 Object.assign(dataset, { overprint }) 직접 호출`);
          }
        }
        const builtinTargets = [
          ['Object', new Set(['defineProperty', 'defineProperties'])],
          ['Reflect', new Set(['defineProperty', 'set', 'deleteProperty'])],
        ];
        for (const [builtinName, methods] of builtinTargets) {
          const methodName = matchBuiltinMethodCallee(node.expression, builtinName, methods);
          if (methodName) {
            const targetIsDataset = flatArgs.args[0]
              ? isDatasetExpression(flatArgs.args[0])
              : false;
            const overprintKey =
              methodName === 'defineProperties'
                ? objectLiteralHasOverprint(flatArgs.args[1])
                : flatArg1Candidates.some((value) => value === 'overprint');
            if (targetIsDataset && overprintKey) {
              violations.push(`S-2 ${rel}:${line} — dom-paint-applier.ts 외부 ${builtinName}.${methodName}(dataset, "overprint") 직접 호출`);
            }
          }
        }
      }

      // S-3: low-level overprint predicate direct/aliased call
      if (isS3Scope(rel)) {
        const s3Hit = wrappedTargetCandidates.find((c) => S3_LOW_LEVEL_FUNCS.has(c));
        if (S3_LOW_LEVEL_FUNCS.has(resolvedName) || s3Hit) {
          const target = S3_LOW_LEVEL_FUNCS.has(resolvedName) ? resolvedName : s3Hit;
          violations.push(`S-3 ${rel}:${line} — 저수준 오버프린트 판정 ${target}() 직접 호출`);
        }
      }

      // S-4: low-level zero-ink predicate direct/aliased call
      if (isS4Scope(rel)) {
        const s4Hit = wrappedTargetCandidates.find((c) => S4_LOW_LEVEL_FUNCS.has(c));
        if (S4_LOW_LEVEL_FUNCS.has(resolvedName) || s4Hit) {
          violations.push(`S-4 ${rel}:${line} — 저수준 0-ink 판정 isZeroInkPrintColorSpec() 직접 호출`);
        }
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
          extractMemberName(lhs) === 'overprint' &&
          isDatasetExpression(lhs.expression)
        ) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          violations.push(`S-2 ${rel}:${line} — dom-paint-applier.ts 외부 dataset.overprint 직접 대입`);
        }
      }
      if (ts.isDeleteExpression(node)) {
        const target = unwrapExpression(node.expression);
        if (
          (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) &&
          extractMemberName(target) === 'overprint' &&
          isDatasetExpression(target.expression)
        ) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          violations.push(`S-2 ${rel}:${line} — dom-paint-applier.ts 외부 dataset.overprint 직접 삭제`);
        }
      }
    }

    // S-5: ColorRegistry.getInstance() 싱글톤 우회 금지 (리네임 import / bracket / 별칭 포함)
    if (!S5_ALLOWLIST.has(rel) && ts.isCallExpression(node)) {
      const callee = unwrapExpression(node.expression);
      const isDirectS5 =
        (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) &&
        extractMemberName(callee) === 'getInstance' &&
        ts.isIdentifier(unwrapExpression(callee.expression)) &&
        (resolveAlias(unwrapExpression(callee.expression).text) ??
          unwrapExpression(callee.expression).text) === 'ColorRegistry';
      const isAliasedS5 =
        ts.isIdentifier(callee) && resolveAlias(callee.text) === 'ColorRegistry.getInstance';
      if (isDirectS5 || isAliasedS5) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        violations.push(`S-5 ${rel}:${line} — ColorRegistry.getInstance() 직접 호출 금지 (host-context.ts 경유 필수)`);
      }
    }

    // S-6: FORBIDDEN_*_KEYS.has(...) 직접 조회 금지 (bracket / 구조분해 포함)
    if (!S6_ALLOWLIST.has(rel) && ts.isCallExpression(node)) {
      const callee = unwrapExpression(node.expression);
      const isDirectS6 =
        (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) &&
        extractMemberName(callee) === 'has' &&
        ts.isIdentifier(unwrapExpression(callee.expression)) &&
        /^FORBIDDEN_.*_KEYS$/.test(unwrapExpression(callee.expression).text);
      const isAliasedS6 =
        ts.isIdentifier(callee) && resolveAlias(callee.text) === 'FORBIDDEN_KEYS.has';
      if (isDirectS6 || isAliasedS6) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        violations.push(`S-6 ${rel}:${line} — FORBIDDEN_*_KEYS.has(...) 직접 호출 금지 (isPrototypePollutionKey/isForbiddenSwatchKey 사용)`);
      }
    }

    // S-7: Math.ceil(expr * ppm) / Math.ceil(ppm * expr) 직접 계산 금지 (bracket / 별칭 포함)
    if (!S7_ALLOWLIST.has(rel) && ts.isCallExpression(node) && node.arguments.length === 1) {
      const callee = unwrapExpression(node.expression);
      const isDirectS7 =
        (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) &&
        extractMemberName(callee) === 'ceil' &&
        ts.isIdentifier(unwrapExpression(callee.expression)) &&
        unwrapExpression(callee.expression).text === 'Math' &&
        isUnshadowedGlobal('Math');
      const isAliasedS7 =
        ts.isIdentifier(callee) && resolveAlias(callee.text) === 'Math.ceil';
      if (isDirectS7 || isAliasedS7) {
        const arg = unwrapExpression(node.arguments[0]);
        if (
          ts.isBinaryExpression(arg) &&
          arg.operatorToken.kind === ts.SyntaxKind.AsteriskToken &&
          (isPpmExpression(arg.left) || isPpmExpression(arg.right))
        ) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          violations.push(`S-7 ${rel}:${line} — raw Math.ceil(... * ppm) 금지 (computePositivePxFromMm 사용)`);
        }
      }
    }

    // S-8: 중복 inlineStyleEqual 선언/export 별칭/메서드 금지
    if (!S8_ALLOWLIST.has(rel)) {
      if (ts.isFunctionDeclaration(node) && node.name?.text === 'inlineStyleEqual') {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        violations.push(`S-8 ${rel}:${line} — 중복 function inlineStyleEqual 선언 금지 (paragraph-text-utils.ts 정본 import)`);
      } else if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === 'inlineStyleEqual'
      ) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        violations.push(`S-8 ${rel}:${line} — 중복 const inlineStyleEqual 선언 금지 (paragraph-text-utils.ts 정본 import)`);
      } else if (
        ts.isMethodDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === 'inlineStyleEqual'
      ) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        violations.push(`S-8 ${rel}:${line} — 중복 메서드 inlineStyleEqual 선언 금지 (paragraph-text-utils.ts 정본 import)`);
      } else if (
        ts.isExportSpecifier(node) &&
        node.name.text === 'inlineStyleEqual' &&
        node.propertyName !== undefined
      ) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        violations.push(`S-8 ${rel}:${line} — export 별칭 inlineStyleEqual 금지 (paragraph-text-utils.ts 정본 사용)`);
      }
    }

    // S-10: src/engine/spot-color/ 내 원시 Array.isArray 호출 금지 (safe-record.ts 제외)
    if (rel.startsWith('engine/spot-color/') && !S10_ALLOWLIST.has(rel) && ts.isCallExpression(node)) {
      const callee = unwrapExpression(node.expression);
      const isDirectOrConditionalS10 = isArrayIsArrayRef(callee);
      const isFnMethodS10 =
        (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) &&
        FN_INVOKE_METHODS.has(extractMemberName(callee)) &&
        isArrayIsArrayRef(callee.expression);
      const isReflectApplyS10 =
        matchBuiltinMethodCallee(callee, 'Reflect', new Set(['apply'])) === 'apply' &&
        node.arguments.length >= 1 &&
        isArrayIsArrayRef(node.arguments[0]);
      if (isDirectOrConditionalS10 || isFnMethodS10 || isReflectApplyS10) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        violations.push(`S-10 ${rel}:${line} — src/engine/spot-color/ 내 원시 Array.isArray 사용 금지 (safeIsArray 사용 필수)`);
      }
    }

    ts.forEachChild(node, visit);
    if (isSpotScopeNode(node)) scopeStack.pop();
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
console.log('✓ 공통 별색 엔진 SSOT 우회 없음 (0 violations, S-1..S-8, S-10)');
