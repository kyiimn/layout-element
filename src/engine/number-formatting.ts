/**
 * 순수 숫자 서식 변환 유틸리티 (로마 숫자, 알파벳, 한글 음절, 기호 시퀀스).
 *
 * `list-numbering.ts`와 `note-numbering.ts`가 공통으로 사용한다.
 * DOM·window 참조 금지 (`verify-engine-node.mjs` 준수).
 *
 * @file src/engine/number-formatting.ts
 */

const ROMAN_PAIRS: readonly [number, string][] = [
  [1000, "m"],
  [900, "cm"],
  [500, "d"],
  [400, "cd"],
  [100, "c"],
  [90, "xc"],
  [50, "l"],
  [40, "xl"],
  [10, "x"],
  [9, "ix"],
  [5, "v"],
  [4, "iv"],
  [1, "i"],
];

const HANGUL_CONSONANTS = [
  "가", "나", "다", "라", "마", "바", "사", "아", "자", "차", "카", "타", "파", "하",
  "거", "너", "더", "러", "머", "버", "서", "어", "저", "처", "커", "터", "퍼", "허",
  "고", "노", "도", "로", "모", "보", "소", "오", "조", "초", "코", "토", "포", "호",
  "구", "누", "두", "루", "무", "부", "수", "우", "주", "추", "쿠", "투", "푸", "후",
  "그", "느", "드", "르", "므", "브", "스", "으", "즈", "츠", "크", "트", "프", "흐",
  "기", "니", "디", "리", "미", "비", "시", "이", "지", "치", "키", "티", "피", "히",
] as const;

const FOOTNOTE_SYMBOLS = ["*", "†", "‡", "§", "¶", "#"] as const;

/**
 * 1 이상의 정수를 전단사 26진 알파벳 문자열(`a..z, aa..zz`)로 변환한다.
 */
export const toBijectiveAlpha = (n: number, upper: boolean): string => {
  if (n < 1 || !Number.isFinite(n)) return String(n);
  let v = Math.floor(n);
  let out = "";
  const baseCode = upper ? 65 : 97;
  while (v > 0) {
    v -= 1;
    out = String.fromCharCode(baseCode + (v % 26)) + out;
    v = Math.floor(v / 26);
  }
  return out;
};

/**
 * 1..3999 범위의 정수를 로마 숫자로 변환한다.
 */
export const toRoman = (n: number, upper: boolean): string => {
  const v = Math.floor(n);
  if (v < 1 || v > 3999 || !Number.isFinite(n)) return String(n);
  let rem = v;
  let out = "";
  for (const [val, sym] of ROMAN_PAIRS) {
    while (rem >= val) {
      out += sym;
      rem -= val;
    }
  }
  return upper ? out.toUpperCase() : out;
};

/**
 * 1 이상의 정수를 InDesign 한글 음절 순환 표준(`가, 나, 다, ..., 하, 거, 너, ..., 히`)으로 변환한다.
 */
export const toKoreanHangul = (n: number): string => {
  if (n < 1 || !Number.isFinite(n)) return String(n);
  const v = Math.floor(n);
  const idx = (v - 1) % HANGUL_CONSONANTS.length;
  return HANGUL_CONSONANTS[idx] ?? String(n);
};

/**
 * 1 이상의 정수를 InDesign 기호 각주 표준(`*, †, ‡, §, ¶, #, **, ††, ...`)으로 변환한다.
 */
export const toSymbolSequence = (n: number): string => {
  if (n < 1 || !Number.isFinite(n)) return String(n);
  const v = Math.floor(n);
  const len = FOOTNOTE_SYMBOLS.length;
  const idx = (v - 1) % len;
  const repeat = Math.floor((v - 1) / len) + 1;
  const sym = FOOTNOTE_SYMBOLS[idx] ?? "*";
  return sym.repeat(repeat);
};
