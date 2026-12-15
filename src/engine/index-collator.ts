/**
 * 순수 색인(Index) 정렬기 및 섹션 헤딩(한글 초성 ㄱ..ㅎ / 영문 A..Z / 기호·숫자) 판별기.
 *
 * DOM·window 참조 금지 (`verify-engine-node.mjs` 준수).
 *
 * @file src/engine/index-collator.ts
 */

import type { IndexKoreanSortMode, IndexTopicData } from "../types";

const CHOSEONG_TO_SECTION = [
  "ㄱ", "ㄱ", "ㄴ", "ㄷ", "ㄷ", "ㄹ", "ㅁ", "ㅂ", "ㅂ", "ㅅ",
  "ㅅ", "ㅇ", "ㅈ", "ㅈ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ",
] as const;

export const KOREAN_INDEX_SECTIONS = [
  "ㄱ", "ㄴ", "ㄷ", "ㄹ", "ㅁ", "ㅂ", "ㅅ", "ㅇ", "ㅈ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ",
] as const;

export const ALPHA_INDEX_SECTIONS = [
  "A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M",
  "N", "O", "P", "Q", "R", "S", "T", "U", "V", "W", "X", "Y", "Z",
] as const;

/** 자음+모음순(가나다순) 섹션의 대표 기본 음절(초성+ㅏ). */
export const KOREAN_INDEX_SYLLABLE_SECTIONS = [
  "가", "나", "다", "라", "마", "바", "사", "아", "자", "차", "카", "타", "파", "하",
] as const;

const INDEX_COLLATOR = new Intl.Collator("ko-KR", { sensitivity: "base", numeric: true });

const toChoseongSection = (section: string): string => {
  if (section === "기호" || section === "숫자") return section;
  const code = section.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) {
    const choseongIdx = Math.floor((code - 0xac00) / 588);
    return CHOSEONG_TO_SECTION[choseongIdx] ?? "기호";
  }
  return section;
};

/**
 * 색인 문자열의 첫 글자를 기준으로 섹션 헤딩을 판별한다.
 * `consonant`(기본)는 초성 14자음(`ㄱ..ㅎ`), `consonantPlusVowel`은 완성형 한글에서
 * 종성을 제거한 초성+중성 대표 음절(`가`, `고`...)을 반환한다. 영문/숫자/기호 규칙은 동일.
 */
export const resolveIndexSectionHeading = (
  rawText: string,
  mode: IndexKoreanSortMode = "consonant",
): string => {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) return "기호";
  const code = trimmed.charCodeAt(0);

  // 완성형 한글 (가..힣)
  if (code >= 0xac00 && code <= 0xd7a3) {
    if (mode === "consonantPlusVowel") {
      return String.fromCharCode(0xac00 + Math.floor((code - 0xac00) / 28) * 28);
    }
    const choseongIdx = Math.floor((code - 0xac00) / 588);
    return CHOSEONG_TO_SECTION[choseongIdx] ?? "기호";
  }
  // NFD 조합용 초성 자모 (U+1100..U+1112)
  if (code >= 0x1100 && code <= 0x1112) {
    return CHOSEONG_TO_SECTION[code - 0x1100] ?? "기호";
  }
  // 호환 자모 (ㄱ..ㅎ) — 겹자모는 대표 자모 섹션으로 접는다
  if (code >= 0x3131 && code <= 0x314e) {
    const map: Record<string, string> = {
      "ㄲ": "ㄱ", "ㄳ": "ㄱ", "ㄵ": "ㄴ", "ㄶ": "ㄴ", "ㄸ": "ㄷ",
      "ㄺ": "ㄹ", "ㄻ": "ㄹ", "ㄼ": "ㄹ", "ㄽ": "ㄹ", "ㄾ": "ㄹ",
      "ㄿ": "ㄹ", "ㅀ": "ㄹ", "ㅃ": "ㅂ", "ㅄ": "ㅂ", "ㅆ": "ㅅ", "ㅉ": "ㅈ",
    };
    const ch = trimmed.charAt(0);
    return map[ch] ?? ch;
  }
  // 영문 A-Z / a-z
  if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
    return trimmed.charAt(0).toUpperCase();
  }
  // 숫자 0-9
  if (code >= 48 && code <= 57) {
    return "숫자";
  }
  return "기호";
};

const ALPHA_SECTION_BASE_RANK = 2 + KOREAN_INDEX_SECTIONS.length;
const OTHER_SECTION_RANK = 100;
const MAX_INDEX_TOPIC_DEPTH = 4;

const getSectionRank = (section: string): number => {
  if (section === "기호") return 0;
  if (section === "숫자") return 1;
  const koIdx = (KOREAN_INDEX_SECTIONS as readonly string[]).indexOf(section);
  if (koIdx >= 0) return 2 + koIdx;
  const enIdx = (ALPHA_INDEX_SECTIONS as readonly string[]).indexOf(section);
  if (enIdx >= 0) return ALPHA_SECTION_BASE_RANK + enIdx;
  return OTHER_SECTION_RANK;
};

/**
 * 두 색인 문자열을 `기호 < 숫자 < 한글 < A..Z` 대분류 순위와 `ko-KR` 콜레이터로 비교한다.
 * `consonant` 모드는 초성(ㄱ..ㅎ) 기준 세분 순위로 비교하고, `consonantPlusVowel` 모드는
 * 초성+중성 음절 헤딩을 초성으로 정규화해 동일한 대분류 순위를 유지한 뒤 비교한다.
 */
export const compareIndexStrings = (
  a: string,
  b: string,
  mode: IndexKoreanSortMode = "consonant",
): number => {
  const secA = toChoseongSection(resolveIndexSectionHeading(a, mode));
  const secB = toChoseongSection(resolveIndexSectionHeading(b, mode));
  const rankDiff = getSectionRank(secA) - getSectionRank(secB);
  if (rankDiff !== 0) return rankDiff;
  return INDEX_COLLATOR.compare(a, b);
};

/**
 * `sortBy ?? levels` 우선 규칙으로 두 토픽의 계층 정렬 순서를 비교한다.
 */
export const compareIndexTopics = (
  a: IndexTopicData,
  b: IndexTopicData,
  mode: IndexKoreanSortMode = "consonant",
): number => {
  for (let i = 0; i < MAX_INDEX_TOPIC_DEPTH; i++) {
    const rawSortA = a.sortBy?.[i]?.trim() ?? "";
    const rawSortB = b.sortBy?.[i]?.trim() ?? "";
    const keyA = rawSortA.length > 0 ? rawSortA : (a.levels[i] ?? "").trim();
    const keyB = rawSortB.length > 0 ? rawSortB : (b.levels[i] ?? "").trim();
    if (keyA === "" && keyB === "") return 0;
    if (keyA === "") return -1;
    if (keyB === "") return 1;
    const cmp = compareIndexStrings(keyA, keyB, mode);
    if (cmp !== 0) return cmp;
  }
  return 0;
};
