#!/usr/bin/env node
/**
 * 엔진 계층 DOM 참조 정적 감시 (엔진 우선 원칙 §3.0 규칙 1).
 *
 * `src/engine/` 내 소스가 DOM API/요소를 참조하지 않는지 **정적으로** 검사한다.
 * 런타임 검사(`verify-engine-node.mjs`)가 일부 엔진 파일만 import하는 것과 달리,
 * 이 스크립트는 걸침(cross-page-span/cross-page-geometry)·회전(affine-transform) 등
 * 신규 엔진 파일을 포함해 **전수** 스캔한다.
 *
 * 검사 방식:
 *   1. 주석(라인 주석·블록 주석)과 문자열 리터럴을 제거한다 (오탐 제거).
 *   2. 잔여 코드에서 DOM 전용 토큰(전역 객체·타입명·API 메서드)을 탐지한다.
 *   3. 일치가 있으면 파일:라인과 토큰을 보고하고 비정상 종료한다.
 *
 * 주의: `textContent`·`style`·`children`은 엔진의 데이터 프로퍼티명
 * (`TextFrameEngine.textContent`, `BorderFace.style`, `FrameData.children`)과
 * 충돌하므로 감시 대상에서 제외한다.
 *
 * 실행: node scripts/verify-engine-dom-free.mjs
 * @file scripts/verify-engine-dom-free.mjs
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'engine');

// DOM 전용 토큰 (엔진에서 정당하게 등장할 수 없는 것만).
const TOKENS = [
  /\bdocument\./,
  /\bwindow\./,
  /(?<![.\w$])(?:window|document)(?!\s*\?:|\s*:|\w|\$)/,
  /\?\s*(?:window|document)\s*:/,
  /\bcustomElements\b/,
  /\bgetSelection\b/,
  /\bnavigator\./,
  /\blocation\./,
  /\bscreen\./,
  /\bglobalThis\.(window|document)\b/,
  /\blocalStorage\b/,
  /\bsessionStorage\b/,
  /\bHTMLElement\b/,
  /\bHTMLCanvasElement\b/,
  /\bHTMLImageElement\b/,
  /\bHTMLDivElement\b/,
  /\bSVGElement\b/,
  /\bHTMLOrSVGElement\b/,
  /\bHTMLElementTagNameMap\b/,
  /\bElement\b/,
  /\bquerySelector(All)?\b/,
  /\bgetAttribute\b/,
  /\bsetAttribute\b/,
  /\bgetBoundingClientRect\b/,
  /\baddEventListener\b/,
  /\bremoveEventListener\b/,
  /\bdispatchEvent\b/,
  /\bclassList\b/,
  /\bdataset\b/,
  /\bcreateElement(NS)?\b/,
  /\bgetElementById\b/,
  /\bappendChild\b/,
  /\bremoveChild\b/,
  /\binsertBefore\b/,
  /\breplaceChild\b/,
  /\binnerHTML\b/,
  /\binnerText\b/,
  /\bgetComputedStyle\b/,
  /\bshadowRoot\b/,
  /\battachShadow\b/,
  /\brequestAnimationFrame\b/,
  /\bcancelAnimationFrame\b/,
  /\blocalName\b/,
  /\boffset(Width|Height|Left|Top)\b/,
  /\bclient(Width|Height)\b/,
  /\bscroll(Width|Height)\b/,
  /\bFontFace\b/,
  /\bCustomEvent\b/,
  /\bMouseEvent\b/,
  /\bKeyboardEvent\b/,
  /\bPointerEvent\b/,
  /\b_rawData\b/,
  // `.items`(DOM 요소 속성 접근)만 감지한다 — `[...items]` 스프레드 문법과
  // 옵셔널 체이닝 `?.items`(데이터 프로퍼티 접근)은 음수 룩비하인드로 제외한다.
  /(?<![.?])\.items\b/,
  /\bnew\s+Image\b/,
  /\bself\s*(?:\?\.|\.)\s*(?:window|document)\b/,
  /\bglobalThis\s*(?:\?\.|\.)\s*(?:window|document|navigator|location|screen|localStorage|sessionStorage)\b/,
  /\)\s*(?:\?\.|\.)\s*(?:window|document)\b/,
  /\bOffscreenCanvas\b/,
  /\bCanvasRenderingContext2D\b/,
  /\bDOMParser\b/,
  /\bXMLSerializer\b/,
  /\bMutationObserver\b/,
  /\bIntersectionObserver\b/,
  /\bResizeObserver\b/,
];

/** 재귀적으로 `.ts` 파일을 수집한다. */
function collectTs(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) collectTs(p, out);
    else if (extname(p) === '.ts') out.push(p);
  }
  return out;
}

const RAW_TOKENS = [
  /\b(?:globalThis|self)\s*(?:\?\.\s*)?\[\s*['"`](?:window|document|navigator|location|screen|localStorage|sessionStorage)['"`](?:\s+as\s+[^\]\n]+)?\s*\]/,
];

/** 주석(`//`, `/* *\/`)만 공백으로 치환한 코드를 반환한다 (대괄호 DOM 전역 접근 검사 전용, 문자열 리터럴 보존). */
function stripCommentsOnly(src) {
  const out = [];
  let i = 0;
  const n = src.length;
  let inBlock = false;
  while (i < n) {
    if (inBlock) {
      if (src[i] === '*' && src[i + 1] === '/') { inBlock = false; i += 2; out.push(' ', ' '); }
      else { out.push(src[i] === '\n' ? '\n' : ' '); i++; }
      continue;
    }
    if (src[i] === '/' && src[i + 1] === '*') { inBlock = true; i += 2; out.push(' ', ' '); continue; }
    if (src[i] === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') { out.push(' '); i++; }
      continue;
    }
    if (src[i] === '"' || src[i] === "'" || src[i] === '`') {
      const q = src[i];
      out.push(q);
      i++;
      while (i < n) {
        if (src[i] === '\\' && i + 1 < n) {
          out.push(src[i], src[i + 1]);
          i += 2;
          continue;
        }
        out.push(src[i]);
        if (src[i] === q) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    out.push(src[i]);
    i++;
  }
  return out.join('');
}

const REGEX_PREFIX_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'delete',
  'void',
  'typeof',
  'yield',
  'await',
  'in',
  'instanceof',
  'new',
  'of',
  'else',
  'do',
]);

const CONTROL_PAREN_KEYWORDS = new Set(['if', 'while', 'for', 'with']);

const REGEX_PREFIX_TOKENS = new Set([
  '', '(', '[', ',', '{', ';', ':', '?', '!', '&', '|', '=', '+', '-', '*', '%', '^', '~', '<', '>',
  ')_ctrl', '}_block',
]);

function canStartRegex(prevToken, prevWord, bangIsPostfix) {
  if (prevToken === '!') return !bangIsPostfix;
  if (REGEX_PREFIX_TOKENS.has(prevToken)) return true;
  return REGEX_PREFIX_KEYWORDS.has(prevWord);
}

/** 주석(`//`, `/* *\/`)과 문자열/정규식 리터럴을 공백으로 치환한 코드를 반환한다 (템플릿 `${...}` 보간 코드는 보존). */
function stripCommentsAndStrings(src) {
  const out = [];
  let i = 0;
  const n = src.length;
  let inBlock = false;
  let prevNonWs = '';
  let prevWord = '';
  let prevWasDot = false;
  let bangIsPostfix = false;
  const parenIsCtrlStack = [];
  const braceIsExprStack = [];
  // Stack of brace depths for active template literal `${ ... }` interpolations.
  const templateBraceStack = [];
  const consumeTemplateLiteral = () => {
    out.push(' ');
    i++;
    while (i < n) {
      if (src[i] === '\\') { out.push(' ', ' '); i += 2; continue; }
      if (src[i] === '`') { out.push(' '); i++; prevNonWs = '`'; prevWord = ''; return; }
      if (src[i] === '$' && src[i + 1] === '{') {
        out.push(' ', ' ');
        i += 2;
        templateBraceStack.push(0);
        prevNonWs = '{';
        prevWord = '';
        return;
      }
      out.push(src[i] === '\n' ? '\n' : ' ');
      i++;
    }
  };
  const consumeRegexLiteral = () => {
    out.push(' ');
    i++;
    let inCharClass = false;
    while (i < n && src[i] !== '\n') {
      if (src[i] === '\\') {
        out.push(' ');
        if (i + 1 < n) {
          out.push(src[i + 1] === '\n' ? '\n' : ' ');
          i += 2;
        } else {
          i++;
        }
        continue;
      }
      if (src[i] === '[') {
        inCharClass = true;
        out.push(' ');
        i++;
        continue;
      }
      if (src[i] === ']') {
        inCharClass = false;
        out.push(' ');
        i++;
        continue;
      }
      if (src[i] === '/' && !inCharClass) {
        out.push(' ');
        i++;
        while (i < n && /[a-zA-Z]/.test(src[i])) {
          out.push(' ');
          i++;
        }
        prevNonWs = '/';
        prevWord = '';
        return;
      }
      out.push(' ');
      i++;
    }
    prevNonWs = '/';
    prevWord = '';
  };
  while (i < n) {
    if (inBlock) {
      if (src[i] === '*' && src[i + 1] === '/') { inBlock = false; i += 2; out.push(' ', ' '); }
      else { out.push('\n'.includes(src[i]) ? src[i] : ' '); i++; }
      continue;
    }
    if (src[i] === '/' && src[i + 1] === '*') { inBlock = true; i += 2; out.push(' ', ' '); continue; }
    if (src[i] === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') { out.push(' '); i++; }
      continue;
    }
    if (src[i] === '/' && canStartRegex(prevNonWs, prevWord, bangIsPostfix)) {
      consumeRegexLiteral();
      continue;
    }
    if (src[i] === '"' || src[i] === "'") {
      const q = src[i];
      out.push(' ');
      i++;
      while (i < n) {
        if (src[i] === '\\') { out.push(' ', ' '); i += 2; continue; }
        if (src[i] === q) { out.push(' '); i++; break; }
        out.push(src[i] === '\n' ? '\n' : ' ');
        i++;
      }
      prevNonWs = q;
      prevWord = '';
      continue;
    }
    if (src[i] === '`') {
      consumeTemplateLiteral();
      continue;
    }
    if (templateBraceStack.length > 0) {
      if (src[i] === '{') {
        templateBraceStack[templateBraceStack.length - 1] += 1;
        out.push('{');
        i++;
        prevNonWs = '{';
        prevWord = '';
        continue;
      }
      if (src[i] === '}') {
        const depth = templateBraceStack[templateBraceStack.length - 1];
        if (depth === 0) {
          templateBraceStack.pop();
          consumeTemplateLiteral();
          continue;
        }
        templateBraceStack[templateBraceStack.length - 1] = depth - 1;
        out.push('}');
        i++;
        prevNonWs = '}';
        prevWord = '';
        continue;
      }
    }
    const ch = src[i];
    if ((ch === '+' && src[i + 1] === '+') || (ch === '-' && src[i + 1] === '-')) {
      out.push(ch, ch);
      prevNonWs = ch + ch; // '++' 또는 '--'는 REGEX_PREFIX_TOKENS에 없으므로 후속 '/'는 나눗셈
      prevWord = '';
      prevWasDot = false;
      i += 2;
      continue;
    }
    if (ch === '(') {
      parenIsCtrlStack.push(CONTROL_PAREN_KEYWORDS.has(prevWord) && !prevWasDot);
      out.push('(');
      prevNonWs = '(';
      prevWord = '';
      prevWasDot = false;
      i++;
      continue;
    }
    if (ch === ')') {
      const isCtrl = parenIsCtrlStack.pop() === true;
      out.push(')');
      prevNonWs = isCtrl ? ')_ctrl' : ')';
      prevWord = '';
      prevWasDot = false;
      i++;
      continue;
    }
    if (ch === '{') {
      const isExprObj =
        (REGEX_PREFIX_TOKENS.has(prevNonWs) &&
          prevNonWs !== '' &&
          prevNonWs !== ';' &&
          prevNonWs !== '{' &&
          prevNonWs !== ')_ctrl' &&
          prevNonWs !== '}_block') ||
        (REGEX_PREFIX_KEYWORDS.has(prevWord) && prevWord !== 'else' && prevWord !== 'do');
      braceIsExprStack.push(isExprObj);
      out.push('{');
      prevNonWs = '{';
      prevWord = '';
      prevWasDot = false;
      i++;
      continue;
    }
    if (ch === '}') {
      const isExprObj = braceIsExprStack.pop() === true;
      out.push('}');
      prevNonWs = isExprObj ? '}' : '}_block';
      prevWord = '';
      prevWasDot = false;
      i++;
      continue;
    }
    if (/[a-zA-Z0-9_$]/.test(ch)) {
      let word = '';
      while (i < n && /[a-zA-Z0-9_$]/.test(src[i])) {
        word += src[i];
        out.push(src[i]);
        i++;
      }
      prevWord = prevWasDot ? '' : word;
      prevNonWs = word[word.length - 1];
      prevWasDot = false;
      continue;
    }
    out.push(ch);
    if (!/\s/.test(ch)) {
      if (ch === '!') {
        bangIsPostfix =
          prevNonWs === ')' ||
          prevNonWs === ']' ||
          prevNonWs === "'" ||
          prevNonWs === '"' ||
          prevNonWs === '`' ||
          (prevWord !== '' && !REGEX_PREFIX_KEYWORDS.has(prevWord));
      } else {
        bangIsPostfix = false;
      }
      prevNonWs = ch;
      prevWord = '';
      prevWasDot = ch === '.';
    }
    i++;
  }
  return out.join('');
}

const files = collectTs(ROOT);
let violations = 0;

for (const file of files) {
  const src = readFileSync(file, 'utf8');
  const stripped = stripCommentsAndStrings(src);
  const rawNoComments = stripCommentsOnly(src);
  const lines = stripped.split('\n');
  const rawLines = rawNoComments.split('\n');
  for (let lineNo = 0; lineNo < lines.length; lineNo++) {
    const line = lines[lineNo];
    let matched = false;
    for (const token of TOKENS) {
      if (token.test(line)) {
        violations++;
        const rel = file.replace(ROOT + '/', 'src/engine/');
        console.error(`  ✗ ${rel}:${lineNo + 1} — ${token.source}  →  ${line.trim()}`);
        matched = true;
        break; // 라인당 한 번만 보고
      }
    }
    if (matched) continue;
    const rawLine = rawLines[lineNo] ?? '';
    for (const token of RAW_TOKENS) {
      if (token.test(rawLine)) {
        violations++;
        const rel = file.replace(ROOT + '/', 'src/engine/');
        console.error(`  ✗ ${rel}:${lineNo + 1} — ${token.source}  →  ${rawLine.trim()}`);
        break;
      }
    }
  }
}

if (violations > 0) {
  console.error(`\nFAIL: src/engine/ 에서 DOM 참조 ${violations}건 발견 — 엔진 우선 원칙 §3.0 위반.`);
  process.exit(1);
}
console.log('✓ 엔진 계층 DOM 참조 없음 (정적 감시 통과)');
