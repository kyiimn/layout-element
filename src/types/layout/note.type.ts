import { NORMAL_TAB_CHAR } from "@/constants";
import type { FrameBorderStyle } from "./frame.type";
import type { ParagraphBlockStyle } from "./text-frame.type";
import type { TextInlineData } from "./text/text-inline.type";

export type NoteNumberingStyle =
  | "arabic"
  | "upperRoman"
  | "lowerRoman"
  | "upperAlpha"
  | "lowerAlpha"
  | "koreanHangul"
  | "symbols";

export type FootnoteRestartEvery =
  | "none"
  | "page"
  | "spread"
  | "section";
export type EndnoteRestartEvery = "continuous" | "story";
export type NotePrefixSuffixScope = "none" | "reference" | "text" | "both";
export type NoteReferencePosition = "superscript" | "normal" | "subscript";

export type NoteRuleOptions = {
  enabled: boolean;
  weightMm: number;
  style: FrameBorderStyle;
  color: string;
  /** 선 색상 Tint 농도 (0–100, 기본 100, omit-when-default). */
  tint?: number;
  /** 선 색상 오버프린트 지정 (생략 시 `[Black]` 100%는 자동 오버프린트, 그 외 false; omit-when-undefined). */
  overprint?: boolean;
  widthMm?: number;
  leftIndentMm?: number;
  offsetMm: number;
};

export type FootnoteOptions = {
  numberingStyle: NoteNumberingStyle;
  startAt: number;
  /** 각주 번호 재시작 주기. InDesign 기본처럼 번호는 항상 스토리마다 새로 시작하고,
   * 지정 모드(page/spread/section)는 스토리 내부에 추가로 적용된다. */
  restartEvery: FootnoteRestartEvery;
  prefix?: string;
  suffix?: string;
  showPrefixSuffixIn?: NotePrefixSuffixScope;
  referencePosition: NoteReferencePosition;
  referenceCharacterStyleName?: string;
  footnoteParagraphStyleName?: string;
  /**
   * 각주 본문 hanging indent — 엔진이 마커(참조 번호+구분자) 너비만큼 들여쓰기를
   * 자동 주입한다. 래핑 라인과 엔터로 개행된 문단의 모든 라인(마커가 놓인 각주
   * 첫 라인은 제외)이 마커 너비에 정렬된다. 기본 false(InDesign 기본 = 마커 폭
   * 자동 들여쓰기 없음 — 좌측 플러시, hanging look은 문단 스타일 레시피).
   */
  hangingIndent?: boolean;
  /** 번호와 본문 사이 구분 문자열. 기본 `NORMAL_TAB_CHAR`(일반 탭). `\t`(우측밀기 탭) 금지. */
  separator: string;
  /** InDesign CC 2017+ 새 문서 기본(true): 다단 프레임의 각주를 전 컬럼 공유 대역으로 배치한다. */
  spanFootnotesAcrossColumns: boolean;
  minGapBeforeFirstFootnoteMm: number;
  spaceBetweenFootnotesMm: number;
  /** true면 스토리 마지막 프레임의 각주를 본문 바로 아래로 올린다. false(기본)면 컬럼 하단에 붙는다. */
  placeEndOfStoryAtBottom: boolean;
  allowSplitFootnotes: boolean;
  /**
   * 각주 영역이 텍스트 프레임(또는 컬럼) 전체 높이에서 차지할 수 있는 최대 비율(%).
   * 미설정 또는 100 이상이면 비율 상한 없이 본문·각주 수렴 한계까지 허용한다(omit-when-default).
   * 예: `30`이면 각주 영역 전체 높이가 `columnHeightMm * 0.30`을 넘을 수 없으며,
   * 초과 시 분할 또는 다음 컬럼/프레임으로 이월된다.
   */
  maxAreaPercent?: number;
  /** true면 문서 간 번호를 이어 각주 번호를 북 전역 연속으로 매긴다. 기본 false. omit-when-false. */
  continueAcrossBook?: boolean;
  ruleAbove: NoteRuleOptions;
  continuationRuleAbove: NoteRuleOptions;
};

export type EndnoteOptions = {
  title: string;
  titleStyleName?: string;
  numberingStyle: NoteNumberingStyle;
  startAt: number;
  restartEvery: EndnoteRestartEvery;
  prefix?: string;
  suffix?: string;
  showPrefixSuffixIn?: NotePrefixSuffixScope;
  referencePosition: NoteReferencePosition;
  referenceCharacterStyleName?: string;
  endnoteParagraphStyleName?: string;
  separator: string;
  scope: "story" | "document";
  /** true면 문서 간 번호를 이어 미주 번호를 북 전역 연속으로 매긴다. 기본 false. omit-when-false. */
  continueAcrossBook?: boolean;
};

export type NoteItemData = {
  id: string;
  content: string | (string | TextInlineData)[];
  paragraphs?: ParagraphBlockStyle[];
};

export const DEFAULT_FOOTNOTE_OPTIONS: FootnoteOptions = {
  numberingStyle: "arabic",
  startAt: 1,
  restartEvery: "none",
  showPrefixSuffixIn: "none",
  referencePosition: "superscript",
  hangingIndent: false,
  separator: NORMAL_TAB_CHAR,
  spanFootnotesAcrossColumns: true,
  minGapBeforeFirstFootnoteMm: 2,
  spaceBetweenFootnotesMm: 1,
  placeEndOfStoryAtBottom: false,
  allowSplitFootnotes: true,
  ruleAbove: {
    enabled: true,
    weightMm: 0.25,
    style: "solid",
    color: "black",
    widthMm: 30,
    leftIndentMm: 0,
    offsetMm: 1,
  },
  continuationRuleAbove: {
    enabled: true,
    weightMm: 0.25,
    style: "solid",
    color: "black",
    widthMm: 60,
    leftIndentMm: 0,
    offsetMm: 1,
  },
};

export const DEFAULT_ENDNOTE_OPTIONS: EndnoteOptions = {
  title: "미주",
  numberingStyle: "arabic",
  startAt: 1,
  restartEvery: "continuous",
  showPrefixSuffixIn: "none",
  referencePosition: "superscript",
  separator: NORMAL_TAB_CHAR,
  scope: "document",
};
