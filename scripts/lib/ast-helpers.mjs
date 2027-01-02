/**
 * 공통 TypeScript AST 게이트 헬퍼 라이브러리.
 *
 * `verify-spot-color-ssot.mjs`와 `verify-engine-dom-free.mjs`가 공유하는
 * 파서 로딩·파일 수집·표현식 언래핑·정적 문자열 폴딩 로직을 한 곳에 모은다.
 * 각 스크립트는 CLI 루트 인자 처리, 스코프 규칙(S-1..S-4 / DOM 금지), 오류 접두어와
 * exit code를 그대로 유지한 채 이 모듈의 export를 소비한다.
 *
 * @file scripts/lib/ast-helpers.mjs
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPTS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * TypeScript Compiler AST 파서를 로드한다.
 *
 * - `typescript` 패키지가 `createSourceFile`을 제공하면(TS 5.x/6.x) 직접 사용한다.
 * - 워크스페이스 기본이 TS 7.x 네이티브 바이너리(JS AST API 미포함)인 경우,
 *   모노레포 `node_modules/.pnpm/typescript@*` 내 JS 컴파일러(최신 버전 우선)를
 *   폴백으로 사용한다. 검색 루트는 이 모듈의 위치(`scripts/lib`) 기준으로 계산한다.
 *
 * @returns {Promise<object>} `createSourceFile`을 제공하는 TypeScript 모듈
 * @throws {Error} TS 파서를 찾지 못한 경우
 */
export async function loadTypeScriptParser() {
  try {
    const mod = await import('typescript');
    const ts = mod.default ?? mod;
    if (typeof ts?.createSourceFile === 'function') return ts;
  } catch {
    // fall through to pnpm store lookup
  }
  const searchRoots = [
    join(SCRIPTS_DIR, '..', '..', '..', 'node_modules', '.pnpm'),
    join(SCRIPTS_DIR, '..', 'node_modules', '.pnpm'),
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

// 모듈 로드 시 파서를 한 번 확정해 동기 `unwrapExpression`/폴더가 즉시 사용할 수 있게 한다.
const ts = await loadTypeScriptParser();

export { ts };

const COLLECT_EXTENSIONS = ['.ts', '.tsx', '.mts'];

/**
 * 디렉터리 트리를 재귀 순회해 TypeScript 소스 파일을 결정적 순서로 수집한다.
 *
 * `.ts`/`.tsx`/`.mts` 확장자를 지원한다. 반환 순서는 경로 사전순으로 정렬되어
 * 결정적이며, 테스트 파일·스코프 필터링은 호출자가 수집 후 수행한다.
 *
 * @param {string} root - 순회 시작 디렉터리
 * @param {{ extensions?: string[] }} [options] - 수집 확장자 오버라이드
 * @returns {string[]} 정렬된 절대 경로 목록
 */
export function collectTs(root, options = {}) {
  const extensions = options.extensions ?? COLLECT_EXTENSIONS;
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (extensions.includes(extname(p))) out.push(p);
    }
  };
  walk(root);
  out.sort();
  return out;
}

/**
 * 괄호·`as`/`satisfies`·타입 단언·`!`(non-null) 래퍼를 벗겨 실제 표현식을 반환한다.
 *
 * @param {object} expr - TypeScript AST 노드 (null 허용)
 * @returns {object | undefined} 언래핑된 표현식 (입력 null이면 undefined)
 */
export function unwrapExpression(expr) {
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

/**
 * lexical scopeStack 기반 정적 문자열 폴더를 생성한다.
 *
 * 반환된 `fold(expr)`은 다음 기본 폴딩을 지원한다:
 * - 문자열 리터럴 / 표현식 없는 템플릿 리터럴
 * - `+` 문자열 결합, `${}` 템플릿 보간
 * - `.trim()` / `.toLowerCase()` / `.slice(...)`(기본 숫자 인자)
 * - `[...].join(sep)` / 배열 리터럴·문자열 리터럴 인덱싱(`['a'][0]`)
 * - 객체 리터럴 상수 프로퍼티 접근(`{ a: 'NFC' }.a`)
 *
 * 식별자는 scopeStack을 상단→하단으로 조회한다. 해당 스코프의 `stringConsts`에
 * 상수가 있으면 그 값을, `bindings`에 이름이 있으면(섀도잉) `undefined`를 반환해
 * 섀도잉된 식별자가 상수로 오인되지 않게 한다. 각 스코프는 최소한 아래 필드를
 * 제공해야 한다:
 * - `bindings: Set<string>` — 파라미터/로컬/let 등 바인딩 이름
 * - `stringConsts: Map<string, string>` — 상수 문자열
 * - `stringArrayConsts: Map<string, string[]>` — 상수 문자열 배열
 * - `numericConsts: Map<string, number>` — 상수 숫자 (`.slice`/인덱싱용)
 *
 * @param {Array<object>} scopeStack - 스코프 객체 배열 (최상단이 현재 스코프)
 * @returns {(expr: object, depth?: number) => string | undefined} 폴딩 함수
 */
export function createStaticStringFolder(scopeStack) {
  const lookup = (field, name) => {
    if (!Array.isArray(scopeStack)) return undefined;
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      const scope = scopeStack[i];
      if (scope[field]?.has(name)) return scope[field].get(name);
      if (scope.bindings?.has(name)) return undefined;
    }
    return undefined;
  };

  const foldNumber = (expr, depth = 0) => {
    if (!expr || depth > 8) return undefined;
    const u = unwrapExpression(expr);
    if (ts.isNumericLiteral(u)) return Number(u.text);
    if (ts.isPrefixUnaryExpression(u)) {
      const operand = foldNumber(u.operand, depth + 1);
      if (operand === undefined) return undefined;
      if (u.operator === ts.SyntaxKind.MinusToken) return -operand;
      if (u.operator === ts.SyntaxKind.PlusToken) return operand;
      return undefined;
    }
    if (ts.isIdentifier(u)) return lookup('numericConsts', u.text);
    return undefined;
  };

  const foldObjectProp = (obj, key, depth = 0) => {
    if (depth > 8) return undefined;
    let found = undefined;
    let hasMatch = false;
    for (const prop of obj.properties) {
      if (ts.isSpreadAssignment(prop)) return undefined;
      let name;
      if (ts.isIdentifier(prop.name)) name = prop.name.text;
      else if (ts.isStringLiteral(prop.name) || ts.isNoSubstitutionTemplateLiteral(prop.name)) {
        name = prop.name.text;
      } else if (ts.isComputedPropertyName(prop.name)) {
        name = fold(prop.name.expression, depth + 1);
      }
      if (name !== key) continue;
      hasMatch = true;
      if (ts.isPropertyAssignment(prop)) found = fold(prop.initializer, depth + 1);
      else if (ts.isShorthandPropertyAssignment(prop)) found = fold(prop.name, depth + 1);
      else found = undefined;
    }
    return hasMatch ? found : undefined;
  };

  const fold = (expr, depth = 0) => {
    if (!expr || depth > 16) return undefined;
    const u = unwrapExpression(expr);
    if (!u) return undefined;

    if (ts.isStringLiteral(u) || ts.isNoSubstitutionTemplateLiteral(u)) return u.text;

    if (ts.isIdentifier(u)) return lookup('stringConsts', u.text);

    if (
      ts.isBinaryExpression(u) &&
      u.operatorToken.kind === ts.SyntaxKind.PlusToken
    ) {
      const left = fold(u.left, depth + 1);
      const right = fold(u.right, depth + 1);
      if (left !== undefined && right !== undefined) return left + right;
      return undefined;
    }

    if (ts.isTemplateExpression(u)) {
      let out = u.head.text;
      for (const span of u.templateSpans) {
        const part = fold(span.expression, depth + 1);
        if (part === undefined) return undefined;
        out += part + span.literal.text;
      }
      return out;
    }

    if (ts.isElementAccessExpression(u)) {
      const base = unwrapExpression(u.expression);
      const idx = foldNumber(u.argumentExpression, depth + 1);
      if (
        (ts.isStringLiteral(base) || ts.isNoSubstitutionTemplateLiteral(base)) &&
        Number.isInteger(idx) &&
        idx >= 0 &&
        idx < base.text.length
      ) {
        return base.text[idx];
      }
      if (Number.isInteger(idx) && idx >= 0) {
        if (ts.isArrayLiteralExpression(base)) {
          if (idx >= base.elements.length) return undefined;
          const el = base.elements[idx];
          if (ts.isSpreadElement(el)) return undefined;
          return fold(el, depth + 1);
        }
        if (ts.isIdentifier(base)) {
          const arr = lookup('stringArrayConsts', base.text);
          if (arr && idx < arr.length) return arr[idx];
        }
      }
      if (ts.isObjectLiteralExpression(base)) {
        const key = fold(u.argumentExpression, depth + 1);
        if (key !== undefined) return foldObjectProp(base, key, depth + 1);
      }
      return undefined;
    }

    if (ts.isPropertyAccessExpression(u)) {
      const base = unwrapExpression(u.expression);
      if (ts.isObjectLiteralExpression(base)) {
        return foldObjectProp(base, u.name.text, depth + 1);
      }
      return undefined;
    }

    if (ts.isCallExpression(u)) {
      const callee = unwrapExpression(u.expression);
      if (!ts.isPropertyAccessExpression(callee)) return undefined;
      const method = callee.name.text;
      const recv = unwrapExpression(callee.expression);

      if ((method === 'trim' || method === 'toLowerCase') && u.arguments.length === 0) {
        const base = fold(recv, depth + 1);
        if (base === undefined) return undefined;
        return method === 'trim' ? base.trim() : base.toLowerCase();
      }

      if (method === 'slice') {
        const base = fold(recv, depth + 1);
        if (base === undefined) return undefined;
        const start = u.arguments.length >= 1 ? foldNumber(u.arguments[0], depth + 1) : 0;
        if (start === undefined) return undefined;
        if (u.arguments.length >= 2) {
          const end = foldNumber(u.arguments[1], depth + 1);
          if (end === undefined) return undefined;
          return base.slice(start, end);
        }
        return base.slice(start);
      }

      if (method === 'join') {
        if (u.arguments.length > 1) return undefined;
        let separator = ',';
        if (u.arguments.length === 1) {
          const sep = fold(u.arguments[0], depth + 1);
          if (sep === undefined) return undefined;
          separator = sep;
        }
        if (ts.isArrayLiteralExpression(recv)) {
          const parts = [];
          for (const el of recv.elements) {
            if (ts.isSpreadElement(el)) return undefined;
            const part = fold(el, depth + 1);
            if (part === undefined) return undefined;
            parts.push(part);
          }
          return parts.join(separator);
        }
        if (ts.isIdentifier(recv)) {
          const arr = lookup('stringArrayConsts', recv.text);
          if (arr) return arr.join(separator);
        }
        return undefined;
      }

      return undefined;
    }

    return undefined;
  };

  return fold;
}

/**
 * 바인딩 패턴(식별자·객체/배열 구조분해)에서 모든 바인딩 이름을 `targetSet`에 수집한다.
 *
 * @param {object} nameNode - AST 바인딩 이름 노드
 * @param {Set<string>} targetSet - 수집 대상 집합
 */
export function collectBindingNames(nameNode, targetSet) {
  if (!nameNode) return;
  if (ts.isIdentifier(nameNode)) {
    targetSet.add(nameNode.text);
  } else if (ts.isObjectBindingPattern(nameNode) || ts.isArrayBindingPattern(nameNode)) {
    for (const el of nameNode.elements) {
      if (ts.isBindingElement(el)) collectBindingNames(el.name, targetSet);
    }
  }
}

/**
 * 노드가 lexical scope 경계를 형성하는지 판정한다.
 *
 * @param {object} node - AST 노드
 * @returns {boolean} 스코프 경계이면 `true`
 */
export function isScopeNode(node) {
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

/**
 * 스코프 노드의 직접 선언 바인딩(변수·함수·클래스·타입·import·매개변수·typeParameter·for/catch)을
 * `targetSet`에 수집한다 (`verify-engine-dom-free.mjs` 상위 집합 기준).
 *
 * @param {object} node - 스코프 AST 노드
 * @param {Set<string>} targetSet - 수집 대상 집합
 */
export function populateScopeBindings(node, targetSet) {
  if (ts.isSourceFile(node) || ts.isBlock(node) || ts.isModuleBlock(node)) {
    for (const stmt of node.statements) {
      if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          collectBindingNames(decl.name, targetSet);
        }
      } else if (
        (ts.isFunctionDeclaration(stmt) ||
          ts.isClassDeclaration(stmt) ||
          ts.isInterfaceDeclaration(stmt) ||
          ts.isTypeAliasDeclaration(stmt) ||
          ts.isEnumDeclaration(stmt)) &&
        stmt.name
      ) {
        targetSet.add(stmt.name.text);
      } else if (ts.isImportDeclaration(stmt) && stmt.importClause) {
        if (stmt.importClause.name) targetSet.add(stmt.importClause.name.text);
        const nb = stmt.importClause.namedBindings;
        if (nb) {
          if (ts.isNamespaceImport(nb)) targetSet.add(nb.name.text);
          else if (ts.isNamedImports(nb)) {
            for (const spec of nb.elements) targetSet.add(spec.name.text);
          }
        }
      }
    }
  } else if (ts.isFunctionLike(node)) {
    if (node.name && ts.isIdentifier(node.name)) targetSet.add(node.name.text);
    if (node.typeParameters) {
      for (const tp of node.typeParameters) targetSet.add(tp.name.text);
    }
    for (const param of node.parameters) collectBindingNames(param.name, targetSet);
  } else if (
    (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
    node.initializer &&
    ts.isVariableDeclarationList(node.initializer)
  ) {
    for (const decl of node.initializer.declarations) {
      collectBindingNames(decl.name, targetSet);
    }
  } else if (ts.isCatchClause(node) && node.variableDeclaration) {
    collectBindingNames(node.variableDeclaration.name, targetSet);
  }
}
