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

export type FootnoteRestartEvery = "none" | "page" | "spread" | "section";
export type EndnoteRestartEvery = "continuous" | "story";
export type NotePrefixSuffixScope = "none" | "reference" | "text" | "both";
export type NoteReferencePosition = "superscript" | "normal" | "subscript";

export type NoteRuleOptions = {
  enabled: boolean;
  weightMm: number;
  style: FrameBorderStyle;
  color: string;
  widthMm?: number;
  leftIndentMm?: number;
  offsetMm: number;
};

export type FootnoteOptions = {
  numberingStyle: NoteNumberingStyle;
  startAt: number;
  restartEvery: FootnoteRestartEvery;
  prefix?: string;
  suffix?: string;
  showPrefixSuffixIn?: NotePrefixSuffixScope;
  referencePosition: NoteReferencePosition;
  referenceCharacterStyleName?: string;
  footnoteParagraphStyleName?: string;
  separator: string; // 기본 '\t'
  spanFootnotesAcrossColumns: boolean;
  minGapBeforeFirstFootnoteMm: number;
  spaceBetweenFootnotesMm: number;
  placeEndOfStoryAtBottom: boolean;
  allowSplitFootnotes: boolean;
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
  separator: "\t",
  spanFootnotesAcrossColumns: false,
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
  separator: "\t",
  scope: "document",
};
