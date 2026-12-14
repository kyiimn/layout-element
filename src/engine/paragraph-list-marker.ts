/**
 * 문단 목록 번호(불릿·넘버링) 해석 공통 헬퍼.
 *
 * 목차(TOC)·상호 참조(cross-reference)가 문단의 실제 목록 번호(예: `1.2`)를
 * 동일 계약으로 산출하도록 `computeBlockListMarkersWithState` + 스타일 해석을
 * 한 곳으로 모은다. DOM·window 참조 금지 (`verify-engine-node.mjs` 준수).
 *
 * @file src/engine/paragraph-list-marker.ts
 */

import type { NamedStyleDefinition, ParagraphBlockStyle, ParagraphStyle } from "../types";
import { computeBlockListMarkersWithState } from "./list-numbering";
import { resolveBlockBaseParagraphStyle } from "./style-resolver";

export type ParagraphListMarkerContext = {
  /** 병합된 문서 + 페이지 문단 스타일(`{ ...doc.paragraphStyle, ...page.paragraphStyle }`). */
  baseParagraphStyle: ParagraphStyle;
  /** 문서 수준 문단 스타일 이름(`DocumentData.styleName`). */
  docStyleName: string | undefined;
  /** 페이지 수준 문단 스타일 이름(`PageData.styleName`). */
  pageStyleName: string | undefined;
  /** 프레임 문단 스타일 이름(`TextFrameData.styleName`). */
  frameStyleName: string | undefined;
  /** 문단 블록 스타일 배열(`StoryData.paragraphs` / `TextFrameData.paragraphs`). */
  paragraphs: readonly ParagraphBlockStyle[] | undefined;
  /** 명명 스타일 정의(`DocumentData.styles`). */
  styles: readonly NamedStyleDefinition[] | undefined;
};

/**
 * 문단 블록(`0..blockCount-1`)의 실제 목록 번호 문자열을 산출한다.
 *
 * 문단 스타일 이름 해석 체인은 `ParagraphBlockStyle.styleName ?? TextFrameData.styleName
 * ?? PageData.styleName ?? DocumentData.styleName`이며, 블록의 인라인 `listStyle`가
 * 최우선한다(InDesign 표준).
 */
export const resolveParagraphListMarkerTexts = (
  blockCount: number,
  ctx: ParagraphListMarkerContext,
): string[] => {
  const { markers } = computeBlockListMarkersWithState(blockCount, (idx) => {
    const blk = ctx.paragraphs?.[idx];
    const styleName =
      blk?.styleName ?? ctx.frameStyleName ?? ctx.pageStyleName ?? ctx.docStyleName;
    const resolvedBase = resolveBlockBaseParagraphStyle(ctx.baseParagraphStyle, styleName, ctx.styles);
    return blk?.paragraphStyle?.listStyle ?? resolvedBase.listStyle;
  });
  return markers.map((m) => m?.text ?? "");
};
